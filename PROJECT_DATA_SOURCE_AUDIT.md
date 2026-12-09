# PROJECT DATA SOURCE DISCOVERY, ONBOARDING & SOURCE-AWARE INTELLIGENCE — PRE-IMPLEMENTATION AUDIT

**Date**: 2026-12-08  
**Project**: PowerAI (`d:\SideProjects-NonandaV\Power-Ai`)  
**Scope**: Mandatory pre-implementation audit for the Project Data Source Discovery, Onboarding & Source-Aware Intelligence Addendum.

---

## 1. Audited Components

Inspected in codebase:
- `apps/api/src/modules/integrations/integrations.registry.js`
- `apps/api/src/modules/integrations/contracts/integration.contract.js`
- `apps/api/src/modules/integrations/integrations.service.js`
- `apps/api/src/modules/integrations/integrations.sync.js`
- `apps/api/src/modules/integrations/integrations.routes.js`
- `apps/api/src/modules/integrations/integrations.webhooks.js`
- `apps/api/src/modules/integrations/integrations.events.js`
- `apps/api/prisma/schema.prisma` (`IntegrationProvider`, `IntegrationStatus`, `Project`, `Repository`, `ApplicationProfile`, `Integration`, `IntegrationProjectBinding`, `IntegrationSyncRun`, `IntegrationWebhook`, `IntegrationEvent`, `ReflectionReport`)
- `apps/api/src/modules/projects/projects.routes.js`
- `apps/api/src/modules/intelligence/intelligence.routes.js`
- `apps/api/src/modules/suggestions/suggestions.routes.js` & `services/ai-engine/app/engines/suggestions.py`
- `apps/api/src/modules/solutions/solutions.routes.js` & `services/ai-engine/app/engines/solutions.py`
- `apps/api/src/modules/metrics/metrics.routes.js` & `services/ai-engine/app/engines/metrics_engine.py`
- `apps/api/src/modules/reflections/reflections.routes.js` & `services/ai-engine/app/engines/reflection.py`
- `services/ai-engine/app/analyzers/code_quality.py`
- `services/temporal-worker/src/workflows/improvementLoop.workflow.ts` & `services/temporal-worker/src/activities/loop.activities.ts`
- `apps/web/src/app/projects/page.js`, `apps/web/src/app/integrations/page.js`, `apps/web/src/app/settings/page.js`, `apps/web/src/components/layout/CommandShell.jsx`

---

## 2. Audit Findings (Mapped to Section 2 Questions)

1. **What integration selection functionality already exists?**
   - Organization/project-level provider connections are managed in `IntegrationsPage` (`/integrations`) backed by `createIntegrationRegistry()`, `createIntegrationsService()`, and `Integration` / `IntegrationProjectBinding` in Prisma.
   - However, there is **no pre-connection selection model** separating *"My project uses provider X (SELECTED)"* from *"Provider X has credentials saved or verified (CONFIGURED / CONNECTED)"*.
2. **Can providers be selected before repository connection?**
   - Partially at the org level via creating `Integration` rows without a repo, **not** via a structured project onboarding step where optional providers are selected or skipped prior to linking a repository.
3. **Is provider selection associated with a project?**
   - `IntegrationProjectBinding` and `Integration.projectId` bind existing `Integration` instances to a project, but there is no `ProjectDataSourceSelection` record capturing whether a user selected, deselected, or skipped an optional provider on a project before credentials are supplied.
4. **Can users skip all optional providers?**
   - Not explicitly recorded. `POST /projects` creates an empty project and `/projects` allows linking a repo directly, but there is no guided onboarding flow with `"Skip all optional providers"` / `"Continue with source code only"` tracking.
5. **Can a project operate with GitHub alone?**
   - Technically yes: `POST /projects/:projectId/repositories`, `POST /projects/:projectId/analyze`, and `POST /projects/:projectId/suggestions/generate` work without Sentry/PostHog/Prometheus/Vercel. However, there is **no explicit `SOURCE_CODE_ONLY` mode**, and the UI/orchestrator do not clearly surface what works with GitHub alone versus what requires runtime telemetry.
6. **Does the system know which evidence categories are available?**
   - **No unified assessment exists.** Capabilities and freshness are not aggregated across `Repository`, `ApplicationProfile`, `Integration`, `IntegrationProjectBinding`, and `IntegrationSyncRun` into an explicit availability map (`AVAILABLE`, `PARTIALLY_AVAILABLE`, `STALE`, `NOT_CONFIGURED`, `NOT_SELECTED`, `FAILED`).
7. **Do Suggestions, Solutions, Metrics, and Reflection engines know when evidence is missing?**
   - Partially, with key gaps:
     - `suggestions.py`: Consumes whatever arrays are sent, but does **not** receive a `source_profile` telling it which telemetry/error/analytics providers exist, does not attach `missing_evidence_to_confirm`, and does not distinguish static N+1/error-handling checks as explicit `SOURCE_CODE_ONLY` hypotheses when runtime data is absent.
     - `solutions.py`: Inspects repo files via `SolutionContextBuilder`, but does not break down `code_verified` vs `runtime_verified` vs `product_analytics` vs `hypotheses` from the project source profile.
     - `metrics_engine.py`: Already returns `BASELINE_UNAVAILABLE` when samples are insufficient, but lacks source-aware remediation notes naming which disconnected/unselected provider is needed.
     - `reflection.py`: Returns `PENDING_DATA` or `INCONCLUSIVE` when no metric comparisons exist, instead of explicitly distinguishing `PRODUCT_IMPACT_UNVERIFIED` when production telemetry sources are absent/unverified.
     - `improvementLoop.workflow.ts` / `loop.activities.ts`: Does not consult the project's data-source registry to record per-provider skipped-stage reasons (`SENTRY`, `PROMETHEUS`, `POSTHOG`, `VERCEL`) in `stageCheckpoints`.
8. **Which existing Phase H & Core services can be reused directly without rebuilding?**
   - **Reuse verbatim**:
     - `createIntegrationRegistry()` (extend provider definitions with catalogue & evidence metadata; single source of truth).
     - `encryptCredentials` / `decryptCredentials` / `redactSensitiveObject` (`config/crypto.js`, `integration.contract.js`).
     - `createIntegrationsService()` (strictly enforces `CONFIGURED` vs `CONNECTED` verification gate).
     - `createIntegrationSyncService()`, `createUnifiedWebhooksRouter()`, `createIntegrationEventsService()`, `createMcpService()`.
     - All 7 Phase H adapters (`GitHubAdapter`, `SentryAdapter`, `PostHogAdapter`, `VercelAdapter`, `PrometheusAdapter`, `SlackAdapter`, `McpAdapter`).
     - `ApplicationProfile` & `run_static_and_security_scan` (`code_quality.py`).

---

## 3. Minimal Additions Planned (Zero Duplication)

1. Extend `packages/shared-schemas` with `ANALYSIS_MODES`, `EVIDENCE_AVAILABILITY_STATES`, `PROJECT_SOURCE_DISPLAY_STATES`, and `DATA_SOURCE_CATEGORIES`.
2. Add `ProjectDataSourceSelection` model and onboarding/analysisMode metadata on `Project` in Prisma (`schema.prisma` + additive migration) — zero duplicate `Integration` or credential tables.
3. Enrich `createIntegrationRegistry()` with `categoryKey`, `isOptional`, `supportedDataTypes`, `availableSyncMethods`, `evidenceCategory`, and `documentationGuidance`.
4. Implement `projectSources.service.js` & `projectSources.routes.js` providing the catalogue, onboarding step progression, selection persistence, freshness calculation, capability assessment, `SOURCE_CODE_ONLY`/`CONNECTED_DATA`/`HYBRID` derivation, missing-context explanations, and dynamic provider connection/reconfiguration helpers.
5. Pass `source_profile` into AI Engine contracts (`/suggestions/generate`, `/solutions/explore`, `/metrics/compare`, `/baselines/compute`, `/reflections/generate`) and extend `code_quality.py`, `suggestions.py`, `solutions.py`, `metrics_engine.py`, `reflection.py` (adding `PRODUCT_IMPACT_UNVERIFIED`), and Temporal `runObservationCycleActivity`.
6. Build `/projects/new/sources` onboarding flow and `/projects/[projectId]/data-sources` Project Intelligence Profile in pure JS (`apps/web`), linking cleanly from `/projects`, `/integrations`, and `/intelligence`.
