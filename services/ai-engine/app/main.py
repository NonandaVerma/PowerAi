from fastapi import Depends, FastAPI
from app.agents.supervisor import run_supervisor_workflow
from app.analyzers.ast_analyzer import analyze_codebase
from app.analyzers.code_quality import run_static_and_security_scan
from app.analyzers.repo_ingestor import ingest_repository, list_source_files
from app.core.auth import verify_internal_token
from app.core.config import settings
from app.engines.metrics_engine import (
    baseline_engine,
    collection_engine,
    comparison_engine,
    normalization_engine,
)
from app.engines.reflection import generate_reflection
from app.engines.solutions import explore_solutions
from app.engines.suggestions import generate_suggestions
from app.knowledge.indexer import index_repository_knowledge
from app.llm.router import model_router
from app.models.contracts import (
    AnalyzeRepoRequest,
    AnalyzeRepoResponse,
    CollectMetricsRequest,
    CollectMetricsResponse,
    CompareMetricsRequest,
    CompareMetricsResponse,
    ComputeBaselineRequest,
    ComputeBaselineResponse,
    CreatePrRequest,
    CreatePrResponse,
    ExecuteTaskRequest,
    ExecuteTaskResponse,
    ExploreSolutionsRequest,
    ExploreSolutionsResponse,
    GenerateReflectionRequest,
    GenerateReflectionResponse,
    GenerateSuggestionsRequest,
    GenerateSuggestionsResponse,
    KnowledgeIndexRequest,
    KnowledgeIndexResponse,
    PublishBranchRequest,
    PublishBranchResponse,
    SecurityScanRequest,
    SupervisorRequest,
    SupervisorResponse,
    TestRunRequest,
    TestRunResult,
)
from app.sandbox.executor import (
    create_github_pull_request,
    execute_engineering_task,
    push_approved_branch,
    run_project_tests,
)

app = FastAPI(title="PowerAI Intelligence Engine", version="0.1.0")


@app.get("/internal/v1/health")
async def health():
    return {
        "status": "ok",
        "service": "powerai-ai-engine",
        "configured_llm_providers": model_router.configured_providers(True),
        "workspace_root": str(settings.workspace_root),
    }


@app.post(
    "/internal/v1/intelligence/analyze",
    response_model=AnalyzeRepoResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def analyze_repository(req: AnalyzeRepoRequest):
    repo_path, commit_sha = ingest_repository(
        project_id=req.project_id,
        clone_url=req.clone_url,
        provider=req.provider,
        branch=req.branch,
        github_token=req.github_token,
    )
    files = list_source_files(repo_path)
    arch = analyze_codebase(repo_path, files)
    initial_findings = run_static_and_security_scan(repo_path, files)

    penalty = sum(
        10 if f.severity == "CRITICAL" else 5 if f.severity == "HIGH" else 2
        for f in initial_findings
    )
    health_score = max(35.0, round(98.0 - penalty, 1))

    return AnalyzeRepoResponse(
        commit_sha=commit_sha,
        languages=arch["languages"],
        frameworks=arch["frameworks"],
        dependencies=arch["dependencies"],
        architecture_type=arch["architecture_type"],
        architecture_summary=arch["architecture_summary"],
        frontend_modules=arch["frontend_modules"],
        backend_modules=arch["backend_modules"],
        api_routes=arch["api_routes"],
        database_entities=arch["database_entities"],
        config_files=arch["config_files"],
        external_services=arch["external_services"],
        identified_risks=arch["identified_risks"],
        diagram_mermaid=arch["diagram_mermaid"],
        health_score=health_score,
        components=arch["components"],
        relationships=arch["relationships"],
        initial_findings=initial_findings,
    )


@app.post(
    "/internal/v1/agents/supervisor/run",
    response_model=SupervisorResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def supervisor_run(req: SupervisorRequest):
    return await run_supervisor_workflow(req)


@app.post(
    "/internal/v1/engineering/execute",
    response_model=ExecuteTaskResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def engineering_execute(req: ExecuteTaskRequest):
    return await execute_engineering_task(req)


@app.post(
    "/internal/v1/engineering/publish-branch",
    response_model=PublishBranchResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def engineering_publish_branch(req: PublishBranchRequest):
    return push_approved_branch(req)


@app.post(
    "/internal/v1/engineering/create-pr",
    response_model=CreatePrResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def engineering_create_pr(req: CreatePrRequest):
    return await create_github_pull_request(req)


@app.post(
    "/internal/v1/testing/run",
    response_model=TestRunResult,
    dependencies=[Depends(verify_internal_token)],
)
async def testing_run(req: TestRunRequest):
    return run_project_tests(req)


@app.post(
    "/internal/v1/security/scan",
    dependencies=[Depends(verify_internal_token)],
)
async def security_scan(req: SecurityScanRequest):
    repo_path = settings.workspace_root / req.project_id / "repo"
    if not repo_path.exists() and req.clone_url:
        repo_path, _ = ingest_repository(req.project_id, req.clone_url, branch=req.branch)
    if not repo_path.exists():
        return {"findings": []}
    files = list_source_files(repo_path)
    scanned = run_static_and_security_scan(repo_path, files)
    sec_findings = [
        {
            "scanner": "AI_AUTH_ANALYZER",
            "rule_id": f.category,
            "severity": f.severity,
            "title": f.title,
            "description": f.description,
            "affected_component": f.affected_file or "repository",
            "file_path": f.affected_file,
            "line_number": f.start_line,
            "evidence": f.evidence,
            "remediation": f.recommended_resolution,
        }
        for f in scanned
        if f.source_module == "SECURITY"
    ]
    return {"findings": sec_findings}


@app.post(
    "/internal/v1/suggestions/generate",
    response_model=GenerateSuggestionsResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def suggestions_generate(req: GenerateSuggestionsRequest):
    return generate_suggestions(req)


@app.post(
    "/internal/v1/solutions/explore",
    response_model=ExploreSolutionsResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def solutions_explore(req: ExploreSolutionsRequest):
    return await explore_solutions(req)


@app.post(
    "/internal/v1/metrics/normalize",
    dependencies=[Depends(verify_internal_token)],
)
async def metrics_normalize(payload: dict):
    samples, skipped = normalization_engine.normalize(
        payload.get("raw_payloads") or [],
        default_source=str(payload.get("source") or "INTERNAL"),
        default_env=str(payload.get("environment") or "production"),
    )
    return {
        "normalized_samples": [s.model_dump() for s in samples],
        "skipped_invalid": skipped,
    }


@app.post(
    "/internal/v1/metrics/collect",
    response_model=CollectMetricsResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def metrics_collect(req: CollectMetricsRequest):
    return collection_engine.collect(req)


@app.post(
    "/internal/v1/baselines/compute",
    response_model=ComputeBaselineResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def baselines_compute(req: ComputeBaselineRequest):
    return baseline_engine.compute(req)


@app.post(
    "/internal/v1/metrics/compare",
    response_model=CompareMetricsResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def metrics_compare(req: CompareMetricsRequest):
    return comparison_engine.compare(req)


@app.post(
    "/internal/v1/reflections/generate",
    response_model=GenerateReflectionResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def reflections_generate(req: GenerateReflectionRequest):
    return await generate_reflection(req)


@app.post(
    "/internal/v1/knowledge/index",
    response_model=KnowledgeIndexResponse,
    dependencies=[Depends(verify_internal_token)],
)
async def knowledge_index(req: KnowledgeIndexRequest):
    return index_repository_knowledge(req)
