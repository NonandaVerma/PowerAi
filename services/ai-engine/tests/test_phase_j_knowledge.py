from pathlib import Path
from app.engines.suggestions import generate_suggestions
from app.engines.solutions import explore_solutions
from app.engines.reflection import generate_reflection
from app.knowledge.indexer import index_repository_knowledge
from app.models.contracts import (
    ExploreSolutionsRequest,
    GenerateReflectionRequest,
    GenerateSuggestionsRequest,
    KnowledgeIndexRequest,
)


def _create_sample_repo(root: Path) -> None:
    (root / "src").mkdir(parents=True, exist_ok=True)
    (root / "tests").mkdir(parents=True, exist_ok=True)
    (root / "prisma").mkdir(parents=True, exist_ok=True)

    (root / "package.json").write_text(
        '{"name": "sample-j", "dependencies": {"express": "^4.18.0"}}',
        encoding="utf-8",
    )
    (root / "prisma" / "schema.prisma").write_text(
        "model Invoice {\n  id String @id\n  total Int\n}\n",
        encoding="utf-8",
    )
    (root / "src" / "invoices.js").write_text(
        "import { formatTotal } from './format.js';\n"
        "export function listInvoices(prisma) {\n"
        "  return prisma.invoice.findMany();\n"
        "}\n"
        "app.get('/api/invoices', (req, res) => res.json([]));\n",
        encoding="utf-8",
    )
    (root / "src" / "format.js").write_text(
        "export function formatTotal(cents) { return (cents / 100).toFixed(2); }\n",
        encoding="utf-8",
    )
    (root / "tests" / "invoices.test.js").write_text(
        "import { listInvoices } from '../src/invoices.js';\n"
        "test('lists invoices', () => expect(typeof listInvoices).toBe('function'));\n",
        encoding="utf-8",
    )


def test_knowledge_indexer_full_and_incremental_lifecycle(tmp_path: Path):
    repo_dir = tmp_path / "repo"
    _create_sample_repo(repo_dir)

    full_req = KnowledgeIndexRequest(
        organization_id="org-1",
        project_id="proj-1",
        project_name="SampleJ",
        clone_url=str(repo_dir),
        provider="LOCAL",
        mode="FULL",
    )
    full_res = index_repository_knowledge(full_req)
    assert full_res.files_discovered >= 4
    entity_keys = {e.entity_key for e in full_res.entities}
    assert "file:src/invoices.js" in entity_keys
    assert "db:invoice" in entity_keys
    assert any(e.entity_type == "API_ENDPOINT" and "/api/invoices" in e.name for e in full_res.entities)
    assert any(r.relation_type == "IMPORTS" for r in full_res.relationships)
    assert any(r.relation_type == "READS_FROM" for r in full_res.relationships)
    assert any(r.relation_type == "TESTED_BY" for r in full_res.relationships)

    # Second run INCREMENTAL with no file modifications -> 0 files re-indexed
    inc_noop = index_repository_knowledge(
        KnowledgeIndexRequest(
            organization_id="org-1",
            project_id="proj-1",
            project_name="SampleJ",
            clone_url=str(repo_dir),
            provider="LOCAL",
            mode="INCREMENTAL",
            previous_file_hashes=full_res.file_hashes,
        )
    )
    assert inc_noop.files_indexed == 0
    assert inc_noop.deleted_files == []

    # Modify format.js and delete invoices.test.js
    (repo_dir / "src" / "format.js").write_text(
        "export function formatTotal(cents) { return `$${(cents / 100).toFixed(2)}`; }\n"
        "export function parseCents(v) { return Math.round(Number(v) * 100); }\n",
        encoding="utf-8",
    )
    (repo_dir / "tests" / "invoices.test.js").unlink()

    inc_delta = index_repository_knowledge(
        KnowledgeIndexRequest(
            organization_id="org-1",
            project_id="proj-1",
            project_name="SampleJ",
            clone_url=str(repo_dir),
            provider="LOCAL",
            mode="INCREMENTAL",
            previous_file_hashes=full_res.file_hashes,
        )
    )
    assert "src/format.js" in inc_delta.modified_files
    assert "tests/invoices.test.js" in inc_delta.deleted_files
    assert inc_delta.files_modified == 1
    assert inc_delta.files_deleted == 1


def test_suggestions_annotates_reappeared_and_stale_evidence():
    req = GenerateSuggestionsRequest(
        organization_id="org-1",
        project_id="proj-1",
        engineering_findings=[
            {
                "id": "find-1",
                "title": "Slow invoice scan",
                "description": "Unbounded query",
                "category": "PERFORMANCE",
                "severity": "HIGH",
                "affectedFile": "src/invoices.js",
                "startLine": 3,
                "confidenceScore": 0.9,
                "certaintyLevel": "CONFIRMED",
                "recommendedResolution": "Add pagination",
            }
        ],
        engineering_context={
            "historicalMemories": [
                {
                    "id": "mem-1",
                    "memoryKey": "decision:suggestion:old",
                    "category": "DECISION",
                    "title": "Previously dismissed slow invoice scan",
                    "content": {"status": "DISMISSED"},
                    "relatedFilePaths": ["src/invoices.js"],
                }
            ],
            "relevantEntities": [],
            "unresolvedQuestions": [],
        },
        allow_external_llm=False,
    )
    res = generate_suggestions(req)
    assert len(res.suggestions) >= 1
    first = res.suggestions[0]
    assert first.novelty_status == "REAPPEARED"
    assert first.reappeared is True
    assert len(first.memory_refs) >= 1


def test_solutions_and_reflection_consume_engineering_context():
    import asyncio

    sol_res = asyncio.run(
        explore_solutions(
            ExploreSolutionsRequest(
                organization_id="org-1",
                project_id="proj-1",
                suggestion={
                    "id": "s1",
                    "problemStatement": "Uncached invoice lookup in src/invoices.js",
                    "relevantMetric": "api_latency",
                    "affectedComponents": ["src/invoices.js"],
                    "evidenceRefs": [{"file": "src/invoices.js"}],
                    "severity": "MEDIUM",
                    "certaintyLevel": "CONFIRMED",
                    "confidence": 0.85,
                },
                engineering_context={
                    "relevantEntities": [{"id": "e1", "name": "invoices.js"}],
                    "historicalMemories": [{"id": "m1", "title": "Prior attempt note"}],
                    "executionHistory": [{"id": "t1", "title": "Retry lookup", "status": "FAILED"}],
                },
                allow_external_llm=False,
            )
        )
    )
    assert sol_res.context_summary["engineering_context_used"] is True
    assert sol_res.context_summary["knowledge_entities_used"] == 1
    assert any(
        "failed execution" in " ".join(p.validation_notes).lower()
        for p in sol_res.proposals
    )


def test_reflection_reports_unresolved_memory_context():
    import asyncio

    res = asyncio.run(
        generate_reflection(
            GenerateReflectionRequest(
                organization_id="org-1",
                project_id="proj-1",
                engineering_task={"id": "t1", "status": "AWAITING_APPROVAL", "resultingCommitSha": "abc123", "verificationReport": {"passed": True}},
                code_changes=[{"filePath": "src/invoices.js"}],
                engineering_context={
                    "operationalHistory": [{"id": "r1", "overallOutcome": "INSUFFICIENT_EVIDENCE"}],
                    "unresolvedQuestions": [{"id": "u1", "title": "Need staging latency benchmark"}],
                },
                allow_external_llm=False,
            )
        )
    )
    assert any("unresolved" in lim.lower() for lim in res.limitations)
