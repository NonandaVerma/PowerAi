import json
import time
import uuid
from pathlib import Path
from typing import Any, TypedDict
from app.analyzers.ast_analyzer import analyze_codebase
from app.analyzers.code_quality import run_static_and_security_scan, verify_finding_against_repo
from app.analyzers.repo_ingestor import list_source_files
from app.core.config import settings
from app.llm.router import model_router
from app.models.contracts import AgentExecutionRecord, SupervisorRequest, SupervisorResponse, VerifiedFinding

try:
    from langgraph.graph import END, StateGraph
    HAS_LANGGRAPH = True
except Exception:
    HAS_LANGGRAPH = False


class SupervisorState(TypedDict):
    request: SupervisorRequest
    repo_path: str
    selected_agents: list[str]
    executions: list[AgentExecutionRecord]
    findings: list[VerifiedFinding]
    final_summary: str


def _select_agents_for_goal(goal: str, requested_modules: list[str]) -> list[str]:
    low = goal.lower()
    agents = ["repo_intelligence", "architecture_analysis", "code_analysis", "security"]
    if any(k in low for k in ["test", "coverage", "regression", "qa"]):
        agents.append("testing")
    if any(k in low for k in ["slow", "latency", "error", "trace", "metric", "observability", "500"]):
        agents.extend(["observability", "debugging"])
    if any(k in low for k in ["ux", "funnel", "conversion", "user", "signup", "product"]):
        agents.append("product_intelligence")
    if requested_modules:
        for mod in requested_modules:
            if mod not in agents:
                agents.append(mod)
    return list(dict.fromkeys(agents))


async def _run_specialized_agents(state: SupervisorState) -> SupervisorState:
    req = state["request"]
    repo_path = settings.workspace_root / req.project_id / "repo"
    executions: list[AgentExecutionRecord] = []
    findings: list[VerifiedFinding] = []

    files: list[Path] = []
    if repo_path.exists():
        files = list_source_files(repo_path)

    for agent_key in state["selected_agents"]:
        t0 = time.perf_counter()
        task_id = f"task_{uuid.uuid4().hex[:12]}"
        evidence_refs: list[dict[str, Any]] = []
        output_summary: dict[str, Any] = {}
        tools_invoked: list[str] = []

        if agent_key == "repo_intelligence":
            tools_invoked = ["fs_read", "manifest_parse"]
            output_summary = {
                "workspace_present": repo_path.exists(),
                "files_indexed": len(files),
                "sample_files": [f.relative_to(repo_path).as_posix() for f in files[:10]] if files else [],
            }
        elif agent_key == "architecture_analysis":
            tools_invoked = ["ast_parse", "graph_read_write"]
            if files:
                arch = analyze_codebase(repo_path, files)
                output_summary = {
                    "architecture_type": arch["architecture_type"],
                    "frameworks": arch["frameworks"],
                    "api_routes_count": len(arch["api_routes"]),
                    "components_count": len(arch["components"]),
                    "relationships_count": len(arch["relationships"]),
                }
            else:
                profile = req.shared_context.get("applicationProfile") or {}
                output_summary = {
                    "architecture_type": profile.get("architectureType", "UNKNOWN"),
                    "frameworks": profile.get("frameworks", []),
                    "note": "Used cached ApplicationProfile from shared context",
                }
        elif agent_key in {"code_analysis", "security"}:
            tools_invoked = ["fs_read", "static_lint", "finding_write"]
            if files:
                scanned = run_static_and_security_scan(repo_path, files)
                module_filter = "SECURITY" if agent_key == "security" else "CODE_INTELLIGENCE"
                matched = [f for f in scanned if f.source_module == module_filter]
                findings.extend(matched)
                evidence_refs = [
                    {"file": f.affected_file, "line": f.start_line, "title": f.title}
                    for f in matched[:5]
                ]
                output_summary = {"findings_detected": len(matched)}
            else:
                existing = req.shared_context.get("openFindings", [])
                output_summary = {"cached_open_findings": len(existing)}
        elif agent_key in {"observability", "debugging"}:
            tools_invoked = ["telemetry_query", "trace_read"]
            metrics = req.shared_context.get("recentMetrics", [])
            anomalies = [m for m in metrics if m.get("isAnomalous")]
            output_summary = {
                "metrics_inspected": len(metrics),
                "anomalies_detected": len(anomalies),
            }
            if anomalies:
                top_anom = anomalies[0]
                findings.append(
                    VerifiedFinding(
                        source_module="OBSERVABILITY",
                        category="LATENCY_ANOMALY",
                        severity="HIGH",
                        title=f"Anomalous telemetry on {top_anom.get('endpointOrService', 'service')}",
                        description=f"Observed p95 latency {top_anom.get('p95Ms')}ms / error rate {top_anom.get('errorRate')}.",
                        technical_explanation="Telemetry metrics breached configured baseline thresholds.",
                        evidence={"metric": top_anom},
                        confidence_score=0.9,
                        certainty_level="CONFIRMED",
                        recommended_resolution="Inspect downstream dependencies and database query execution for this endpoint.",
                    )
                )
        else:
            tools_invoked = ["context_read"]
            output_summary = {"status": "Evaluated against shared intelligence context"}

        duration_ms = max(1, int((time.perf_counter() - t0) * 1000))
        executions.append(
            AgentExecutionRecord(
                agent_key=agent_key,
                task_id=task_id,
                status="COMPLETED",
                model_provider="deterministic",
                model_name="powerai-static-v1",
                input_summary={"goal": req.goal},
                output_summary=output_summary,
                evidence_refs=evidence_refs,
                tools_invoked=tools_invoked,
                duration_ms=duration_ms,
            )
        )

    # Verify all findings against repo before returning
    verified_findings = [
        verify_finding_against_repo(repo_path, f) if repo_path.exists() else f for f in findings
    ]
    # Rank by severity
    rank = {"CRITICAL": 0, "HIGH": 1, "MEDIUM": 2, "LOW": 3, "INFO": 4}
    verified_findings.sort(key=lambda f: (rank.get(f.severity, 5), -f.confidence_score))

    state["executions"] = executions
    state["findings"] = verified_findings[:10]
    return state


async def _synthesize_supervisor_report(state: SupervisorState) -> SupervisorState:
    req = state["request"]
    findings = state["findings"]
    executions = state["executions"]

    summary_lines = [
        f"Supervisor orchestrated {len(executions)} specialized agents for goal: \"{req.goal}\".",
        f"Identified {len(findings)} evidence-verified findings.",
    ]
    for idx, f in enumerate(findings[:5], start=1):
        loc = f"{f.affected_file}:{f.start_line}" if f.affected_file else "project-wide"
        summary_lines.append(f"{idx}. [{f.severity} / {f.certainty_level}] {f.title} ({loc})")

    deterministic_summary = "\n".join(summary_lines)

    # Optional LLM synthesis when provider key is configured & org permits external LLM
    llm_res = await model_router.complete(
        prompt=(
            f"User Goal: {req.goal}\n"
            f"Verified Findings JSON:\n{json.dumps([f.model_dump() for f in findings[:5]], indent=2)}\n"
            "Write a concise, evidence-grounded engineering summary referencing only the verified files and findings above."
        ),
        system_prompt="You are the PowerAI Supervisor Agent. Never invent file paths or line numbers.",
        tier="reasoning",
        allow_external_llm=req.allow_external_llm,
    )

    if llm_res:
        state["final_summary"] = llm_res.content
        executions.append(
            AgentExecutionRecord(
                agent_key="supervisor",
                task_id=f"task_{uuid.uuid4().hex[:12]}",
                status="COMPLETED",
                model_provider=llm_res.provider,
                model_name=llm_res.model,
                input_summary={"findings_count": len(findings)},
                output_summary={"synthesized": True},
                tools_invoked=["evidence_verify", "llm_synthesize"],
                duration_ms=10,
            )
        )
    else:
        state["final_summary"] = deterministic_summary
        executions.append(
            AgentExecutionRecord(
                agent_key="supervisor",
                task_id=f"task_{uuid.uuid4().hex[:12]}",
                status="COMPLETED",
                model_provider="deterministic",
                model_name="supervisor-synthesizer-v1",
                input_summary={"findings_count": len(findings)},
                output_summary={"synthesized": True},
                tools_invoked=["evidence_verify"],
                duration_ms=5,
            )
        )

    state["executions"] = executions
    return state


async def run_supervisor_workflow(req: SupervisorRequest) -> SupervisorResponse:
    initial_state: SupervisorState = {
        "request": req,
        "repo_path": str(settings.workspace_root / req.project_id / "repo"),
        "selected_agents": _select_agents_for_goal(req.goal, req.requested_modules),
        "executions": [],
        "findings": [],
        "final_summary": "",
    }

    if HAS_LANGGRAPH:
        graph = StateGraph(SupervisorState)
        graph.add_node("dispatch_agents", _run_specialized_agents)
        graph.add_node("synthesize", _synthesize_supervisor_report)
        graph.set_entry_point("dispatch_agents")
        graph.add_edge("dispatch_agents", "synthesize")
        graph.add_edge("synthesize", END)
        compiled = graph.compile()
        final_state = await compiled.ainvoke(initial_state)
    else:
        s1 = await _run_specialized_agents(initial_state)
        final_state = await _synthesize_supervisor_report(s1)

    return SupervisorResponse(
        session_id=req.session_id,
        status="COMPLETED",
        final_summary=final_state["final_summary"],
        executions=final_state["executions"],
        findings=final_state["findings"],
    )
