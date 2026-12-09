import re
from pathlib import Path
from app.models.contracts import VerifiedFinding

HARDCODED_SECRET_RE = re.compile(
    r"""(?:api_key|secret|password|token)\s*[:=]\s*['"][A-Za-z0-9_\-]{12,}['"]""",
    re.IGNORECASE,
)
EVAL_RE = re.compile(r"""\b(?:eval|new Function)\s*\(""")
EXEC_RE = re.compile(r"""(?:child_process\.exec|subprocess\.(?:run|Popen)\([^)]*shell\s*=\s*True)""")
DANGEROUS_HTML_RE = re.compile(r"""dangerouslySetInnerHTML""")
UNHANDLED_JSON_PARSE_RE = re.compile(r"""JSON\.parse\(""")
SELECT_STAR_RE = re.compile(r"""SELECT\s+\*\s+FROM\s+""", re.IGNORECASE)
LOOP_HEADER_RE = re.compile(r"""\b(?:for\s*\(|for\s+\w+\s+in\b|while\s*\(|\.forEach\s*\(|\.map\s*\()""")
LOOP_DB_QUERY_RE = re.compile(r"""(?:prisma\.|db\.|connection\.|session\.).*(?:findMany|findFirst|findUnique|query|execute|fetch)""")


def verify_finding_against_repo(repo_path: Path, finding: VerifiedFinding) -> VerifiedFinding:
    """
    Evidence Verifier: guarantees affected_file exists in the inspected repo and
    line bounds are valid, preventing fabricated source locations.
    """
    if not finding.affected_file:
        return finding

    candidate = (repo_path / finding.affected_file).resolve()
    try:
        candidate.relative_to(repo_path.resolve())
    except ValueError:
        finding.certainty_level = "HYPOTHESIS"
        finding.confidence_score = min(finding.confidence_score, 0.3)
        finding.affected_file = None
        return finding

    if not candidate.is_file():
        finding.certainty_level = "HYPOTHESIS"
        finding.confidence_score = min(finding.confidence_score, 0.3)
        finding.affected_file = None
        return finding

    lines = candidate.read_text(encoding="utf-8", errors="ignore").splitlines()
    if finding.start_line is not None:
        if finding.start_line < 1 or finding.start_line > len(lines):
            finding.start_line = 1
            finding.end_line = min(len(lines), 5)
            finding.certainty_level = "PROBABLE"
        else:
            snippet = "\n".join(
                lines[finding.start_line - 1 : min(len(lines), finding.end_line or finding.start_line)]
            )
            finding.evidence = {**finding.evidence, "verified_snippet": snippet[:400]}
    return finding


def run_static_and_security_scan(repo_path: Path, files: list[Path]) -> list[VerifiedFinding]:
    findings: list[VerifiedFinding] = []

    for fpath in files:
        ext = fpath.suffix.lower()
        if ext not in {".js", ".jsx", ".ts", ".tsx", ".py", ".sql"}:
            continue
        rel = fpath.relative_to(repo_path).as_posix()
        content = fpath.read_text(encoding="utf-8", errors="ignore")
        lines = content.splitlines()

        # 1. File size / maintainability complexity signal
        if len(lines) > 450:
            findings.append(
                verify_finding_against_repo(
                    repo_path,
                    VerifiedFinding(
                        source_module="CODE_INTELLIGENCE",
                        category="MAINTAINABILITY",
                        severity="MEDIUM",
                        title=f"High module size in {fpath.name} ({len(lines)} lines)",
                        description=f"{rel} exceeds 450 lines, increasing cognitive load and merge conflict risk.",
                        technical_explanation="Large monolithic modules typically combine routing, validation, and domain logic.",
                        affected_file=rel,
                        start_line=1,
                        end_line=min(10, len(lines)),
                        evidence={"line_count": len(lines)},
                        confidence_score=0.92,
                        certainty_level="CONFIRMED",
                        recommended_resolution="Split cohesive responsibilities into dedicated service and helper modules.",
                        estimated_impact="Improves testability and maintainability",
                    ),
                )
            )

        # 2. Line-by-line pattern inspection
        for idx, line in enumerate(lines, start=1):
            if HARDCODED_SECRET_RE.search(line) and "example" not in rel.lower() and "test" not in rel.lower():
                findings.append(
                    verify_finding_against_repo(
                        repo_path,
                        VerifiedFinding(
                            source_module="SECURITY",
                            category="HARDCODED_SECRET",
                            severity="CRITICAL",
                            title=f"Potential hardcoded credential in {fpath.name}:{idx}",
                            description="A credential-like literal assignment was detected in source code.",
                            technical_explanation="Hardcoding secrets in source repositories risks credential leakage via git history.",
                            affected_file=rel,
                            start_line=idx,
                            end_line=idx,
                            evidence={"rule": "HARDCODED_SECRET_RE"},
                            confidence_score=0.88,
                            certainty_level="PROBABLE",
                            recommended_resolution="Move secret values to environment variables or encrypted vault config.",
                            estimated_impact="Eliminates credential exposure risk",
                        ),
                    )
                )

            if EVAL_RE.search(line) or EXEC_RE.search(line):
                findings.append(
                    verify_finding_against_repo(
                        repo_path,
                        VerifiedFinding(
                            source_module="SECURITY",
                            category="CODE_INJECTION_RISK",
                            severity="HIGH",
                            title=f"Unsafe dynamic execution primitive in {fpath.name}:{idx}",
                            description="Detected eval/Function/shell=True invocation which can enable injection if tainted input reaches it.",
                            technical_explanation="Dynamic evaluation or shell interpolation bypasses argument escaping.",
                            affected_file=rel,
                            start_line=idx,
                            end_line=idx,
                            evidence={"rule": "UNSAFE_EXECUTION"},
                            confidence_score=0.90,
                            certainty_level="CONFIRMED",
                            recommended_resolution="Replace with safe parameterized APIs or explicit allowlist dispatch.",
                            estimated_impact="Prevents remote code/command injection",
                        ),
                    )
                )

            if DANGEROUS_HTML_RE.search(line):
                findings.append(
                    verify_finding_against_repo(
                        repo_path,
                        VerifiedFinding(
                            source_module="SECURITY",
                            category="XSS_RISK",
                            severity="HIGH",
                            title=f"Unescaped HTML injection sink in {fpath.name}:{idx}",
                            description="dangerouslySetInnerHTML used; ensure content is strictly sanitized before rendering.",
                            technical_explanation="Rendering unsanitized HTML strings exposes users to stored/reflected XSS.",
                            affected_file=rel,
                            start_line=idx,
                            end_line=idx,
                            evidence={"rule": "DANGEROUS_HTML"},
                            confidence_score=0.87,
                            certainty_level="CONFIRMED",
                            recommended_resolution="Sanitize HTML via DOMPurify or render structured React JSX elements.",
                            estimated_impact="Mitigates XSS vulnerability",
                        ),
                    )
                )

            if SELECT_STAR_RE.search(line):
                findings.append(
                    verify_finding_against_repo(
                        repo_path,
                        VerifiedFinding(
                            source_module="CODE_INTELLIGENCE",
                            category="QUERY_ANTI_PATTERN",
                            severity="LOW",
                            title=f"Wildcard SQL SELECT * in {fpath.name}:{idx}",
                            description="Query selects all columns instead of explicit column projection.",
                            technical_explanation="SELECT * increases I/O payload and couples callers to schema additions.",
                            affected_file=rel,
                            start_line=idx,
                            end_line=idx,
                            evidence={"rule": "SELECT_STAR"},
                            confidence_score=0.85,
                            certainty_level="CONFIRMED",
                            recommended_resolution="Specify explicit required columns in the query projection.",
                            estimated_impact="Reduces query bandwidth and schema coupling",
                        ),
                    )
                )

            if LOOP_HEADER_RE.search(line):
                window_lines = "\n".join(lines[idx - 1 : min(len(lines), idx + 5)])
                if LOOP_DB_QUERY_RE.search(window_lines):
                    findings.append(
                        verify_finding_against_repo(
                            repo_path,
                            VerifiedFinding(
                                source_module="CODE_INTELLIGENCE",
                                category="POTENTIAL_BOTTLENECK_N_PLUS_ONE",
                                severity="MEDIUM",
                                title=f"Potential N+1 query pattern inside loop in {fpath.name}:{idx}",
                                description=(
                                    "Database query detected inside an iterative loop. This may create a performance bottleneck under load. Runtime measurements are unavailable."
                                ),
                                technical_explanation=(
                                    "Static code inspection identified a query inside a loop construct. "
                                    "Actual production latency impact cannot be established without runtime telemetry."
                                ),
                                affected_file=rel,
                                start_line=idx,
                                end_line=min(len(lines), idx + 5),
                                evidence={"rule": "LOOP_QUERY_N_PLUS_ONE", "static_only": True},
                                confidence_score=0.76,
                                certainty_level="PROBABLE",
                                recommended_resolution="Batch queries with WHERE IN / eager loading or dataloader aggregation, then benchmark with runtime metrics.",
                                estimated_impact="Potential latency & DB contention reduction (runtime measurement unavailable)",
                            ),
                        )
                    )

            if UNHANDLED_JSON_PARSE_RE.search(line) and not any("try" in prev for prev in lines[max(0, idx - 5) : idx]):
                findings.append(
                    verify_finding_against_repo(
                        repo_path,
                        VerifiedFinding(
                            source_module="CODE_INTELLIGENCE",
                            category="ERROR_HANDLING_GAP",
                            severity="LOW",
                            title=f"Unguarded JSON.parse in {fpath.name}:{idx}",
                            description="JSON.parse called without an enclosing try/catch block in the immediate context.",
                            technical_explanation="Malformed input strings will throw an unhandled SyntaxError.",
                            affected_file=rel,
                            start_line=idx,
                            end_line=idx,
                            evidence={"rule": "UNHANDLED_JSON_PARSE"},
                            confidence_score=0.74,
                            certainty_level="PROBABLE",
                            recommended_resolution="Wrap untrusted JSON parsing in try/catch or schema validation.",
                            estimated_impact="Prevents uncaught parsing crashes",
                        ),
                    )
                )

            if len(findings) >= 25:
                return findings

    return findings
