# PHASE J — KNOWLEDGE GRAPH & LONG-TERM ENGINEERING MEMORY: PRE-IMPLEMENTATION AUDIT

**Date**: 2026-12-08  
**Project**: PowerAI (`d:\SideProjects-NonandaV\Power-Ai`)  
**Phase**: Phase J  

---

## 1. Existing Reusable Components Inspected

| Component | Location | Current Capability & Reuse Plan |
| :--- | :--- | :--- |
| Prisma Schema & Lifecycle Models | `apps/api/prisma/schema.prisma` | Already stores `Project`, `Repository`, `ApplicationProfile`, `ArchitectureComponent`, `ArchitectureRelationship`, `EngineeringFinding`, `Suggestion`, `SolutionProposal`, `EngineeringTask`, `CodeChange`, `TestExecution`, `ApprovalRequest`, `PullRequest`, `MetricBaseline`, `MetricComparison`, `ReflectionReport`, `ImprovementLoop`, `LoopExecution`, `ProjectDataSourceSelection`. **Reuse verbatim via foreign/reference IDs without duplicating lifecycle entities.** |
| AST & Structural Analyzer | `services/ai-engine/app/analyzers/ast_analyzer.py` | Detects languages, frameworks, `package.json`/`requirements.txt`/`schema.prisma`, Next.js/Express/FastAPI routes, Mongoose/Prisma models, relative JS imports, and Mermaid diagrams. **Extend with Python/JS AST module/function/DB/import/test extraction + SHA-256 incremental file hashing.** |
| Repo Ingestion & Security | `services/ai-engine/app/analyzers/repo_ingestor.py`, `code_quality.py`, `config/crypto.js` | Already handles isolated workspace cloning, local copy ingestion, secret redaction, AES-256-GCM encryption, and static finding verification. **Reuse directly.** |
| Existing Intelligence API & UI | `apps/api/src/modules/intelligence/intelligence.routes.js`, `apps/web/src/app/intelligence/page.js`, `KnowledgeGraphView.jsx` | `@xyflow/react` (`^12.3.5`) is installed; `/intelligence` renders `ArchitectureComponent`/`ArchitectureRelationship`. **Keep intact; build bounded responsive Phase J Explorer on top.** |
| AI Engines | `suggestions.py`, `solutions.py`, `coding_agent.py`, `reflection.py`, `metrics_engine.py` | Already accept project/profile/source-profile context. **Extend request contracts with bounded `engineering_context` without rebuilding engines.** |
| Durable Orchestration | `services/temporal-worker/src/workflows/improvementLoop.workflow.ts`, `loop.activities.ts` | Single durable workflow runtime. **Enrich activities cleanly without adding a second workflow engine.** |

---

## 2. Existing Vector / Embedding / Memory Check

- Searched Prisma schema, `services/ai-engine/requirements.txt`, `apps/api/package.json`, and `services/ai-engine/app/`:
  - **pgvector / `code_embeddings` is NOT implemented** in PostgreSQL or Prisma (only referenced conceptually in `DATABASE_SCHEMA.md`).
  - No `EngineeringMemory` table or `EngineeringContextBuilder` retrieval service exists yet.
  - Because deterministic retrieval using project/entity references, file paths, module relationships, lifecycle references, keywords, recency, verification status, and confidence is exact, transparent, and avoids ungrounded vector infrastructure, pgvector will **not** be added speculatively in Phase J.

---

## 3. Identified Gaps Targeted by Phase J

1. **No Persistent Deduplicated Knowledge Graph**: `ArchitectureComponent` is tied per-`ApplicationProfile` snapshot and recreated from scratch on every `/analyze` call; there are no stable entity keys, file hashes, commit-delta incremental updates, validity states (`CURRENT`, `HISTORICAL`, `SUPERSEDED`, `UNVERIFIED`, `INVALIDATED`), provenance tiers (`SOURCE_VERIFIED`, `INFERRED`, `AI_SUGGESTED`, `INTEGRATION_IMPORTED`, `HUMAN_CONFIRMED`), or links between code entities and lifecycle entities (findings, suggestions, solutions, executions, tests, metrics).
2. **No Long-Term Engineering Memory**: Decisions (accepted/dismissed suggestions, selected/rejected solutions), coding executions (failed/succeeded patches), operational outcomes (regressions, reflections), unresolved gaps, and human architectural corrections are not unified into a queryable, provenance-preserving memory store.
3. **No Bounded `EngineeringContextBuilder`**: Downstream engines (`suggestions`, `solutions`, `coding_agent`, `reflection`, Temporal orchestrator) do not receive a ranked, bounded historical context package when investigating issues or modifying code.
4. **No Recurrence / Reappearance Awareness in Suggestions**: Reintroduced defects or recurring findings lack explicit `NEW` / `RECURRING` / `KNOWN` / `REAPPEARED` / `STALE_EVIDENCE` classification.
5. **No Dedicated Knowledge & Memory Workspace**: `/projects/[projectId]/knowledge`, `/knowledge/graph`, and `/knowledge/memory` with interactive node inspection and auditable human correction workflows do not exist yet.

---

## 4. Proposed Implementation Design & Compatibility

1. **Additive Prisma Models (`20261208110000_phase_j_knowledge_memory_enums` & `20261208110100_phase_j_knowledge_memory_tables`)**:
   - `KnowledgeEntity`, `KnowledgeRelationship`, `KnowledgeIndexSnapshot`, and `EngineeringMemory` scoped by `organizationId` and `projectId`, referencing existing records by ID (`sourceRecordType` / `sourceRecordId` + direct relational provenance) without replacing `ArchitectureComponent` or Phase B–I tables.
2. **Python Incremental Indexer (`services/ai-engine/app/knowledge/indexer.py`)**:
   - Deterministic AST-backed (Python `ast` + JS/TS structured parser + Prisma/SQL/Manifest/Test extractors) file-hash indexer computing `added`, `modified`, `unchanged`, and `deleted` files against stored `fileHashes` and `lastIndexedCommitSha`.
3. **Node.js Knowledge Graph, Memory & `EngineeringContextBuilder` Modules (`apps/api/src/modules/knowledge/`)**:
   - `knowledge.service.js`: incremental + full indexing orchestration, stale/invalidated node handling, provenance-preserving human confirmations/corrections, and bounded `EngineeringContextBuilder`.
   - `memory.service.js`: structured memory ingestion/lifecycle (`CURRENT`, `HISTORICAL`, `SUPERSEDED`, `UNVERIFIED`, `INVALIDATED`), deduplication, human corrections preserving original evidence, and automatic lifecycle hooks across `/analyze`, `/suggestions`, `/solutions`, `/tasks`, `/approvals`, `/metrics`, and `/reflections`.
   - `knowledge.routes.js`: REST endpoints under `/api/v1/projects/:projectId/knowledge/*` & `/memory*` with JWT + RBAC + org/project isolation + audit logging.
4. **Engine & Orchestrator Integrations**:
   - Pass bounded `engineering_context` into Suggestions (`NEW`/`RECURRING`/`KNOWN`/`REAPPEARED`/`STALE_EVIDENCE`), Solutions (prior approaches/failures/constraints), Coding Agent (affected modules/decisions/tests + post-execution memory writeback), Reflection (prior baselines/regressions + memory persistence), and Temporal `runObservationCycleActivity` / `runLangGraphInvestigationActivity`.
5. **Frontend Knowledge Workspace (`apps/web`, Pure JS)**:
   - `/projects/[projectId]/knowledge`, `/projects/[projectId]/knowledge/graph` (responsive bounded `@xyflow/react` explorer + search + node provenance drawer), `/projects/[projectId]/knowledge/memory` (filterable memory timeline + auditable human feedback/correction controls).
