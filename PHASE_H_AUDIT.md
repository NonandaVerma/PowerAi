# PowerAI — Phase H Pre-Implementation Audit (`PHASE_H_AUDIT.md`)

**Audit Date:** 2026-12-08  
**Scope:** Backend (`apps/api`), Python AI Engine (`services/ai-engine`), Temporal Worker (`services/temporal-worker`), Frontend (`apps/web`), Shared Schemas (`packages/shared-schemas`), Infrastructure (`infra/`).

---

## 1. Existing Implementation Inventory (What Can Be Reused)

### 1.1 Encrypted Credential Vault & Security (`apps/api/src/config/crypto.js`)
- `encryptCredentials(payload, masterKey)` & `decryptCredentials({ encryptedCredentials, credentialsIv, credentialsTag }, masterKey)` already provide **AES-256-GCM** encryption at rest using `ENCRYPTION_MASTER_KEY`.
- `maskSecret(secret)` and `redactSecrets(input)` mask credentials and strip common token patterns (`ghp_*`, `github_pat_*`, `sk-*`, `AIza*`, `AKIA*`, private keys).
- `verifyGitHubSignature(rawBody, signatureHeader, secret)` performs constant-time HMAC-SHA256 verification (`X-Hub-Signature-256`) using `req.rawBody` captured in `app.js`.
- `apps/api/src/middleware/auth.js` provides `requireAuth`, `requireOrg`, `requireRole` (`VIEWER < ENGINEER < ADMIN < OWNER`), and `requireProject` tenant/project ownership isolation.
- `apps/api/src/services/audit.js` records immutable `AuditLog` entries.
- **Reuse Decision:** Reuse `encryptCredentials`, `decryptCredentials`, `maskSecret`, `redactSecrets`, and existing auth/RBAC/audit middleware directly; add provider-specific signature verification helpers alongside `verifyGitHubSignature` rather than creating a second encryption or auth system.

### 1.2 Integrations & GitHub Flows (`apps/api/src/modules/integrations/`, `intelligence/`, `tasks/`)
- `Integration` Prisma model (`apps/api/prisma/schema.prisma`) stores `organizationId`, optional `projectId`, `provider` (`IntegrationProvider` enum), `displayName`, `status` (`IntegrationStatus` enum), AES-256-GCM credential columns, `configJson`, and `lastVerifiedAt`.
- `integrations.routes.js` provides `GET /catalog`, `GET /`, `POST /`, `POST /:id/verify` (calls live `https://api.github.com/user` for `GITHUB`), and `DELETE /:id`.
- `intelligence.routes.js` (`GET /projects/:projectId/repositories/github-browse`) and `tasks.routes.js` (`/publish`, `/pull-request`, `/approvals/:id/decide`) query `prisma.integration` for `GITHUB` and decrypt the token transiently.
- **Gap Found:**
  1. `POST /api/v1/integrations` currently marks connections `CONNECTED` immediately before any provider verification runs (violating the `CONFIGURED` vs `CONNECTED` separation).
  2. `IntegrationProvider` lacks `VERCEL`, `PROMETHEUS`, and `SLACK`, and `IntegrationStatus` lacks `NOT_CONFIGURED`, `CONFIGURED`, `CONNECTING`, `DEGRADED`.
  3. No provider registry/adapter interface, project-level bindings table, sync cursors/runs, or unified capability/health contract exist yet.

### 1.3 Webhooks (`apps/api/src/modules/webhooks/webhooks.routes.js`)
- Only `POST /api/v1/webhooks/github` exists, verifying `X-Hub-Signature-256` and emitting an ephemeral `GITHUB_WEBHOOK_RECEIVED` event to `eventBus` without persistence, replay/timestamp checks, idempotency keys, retry handling, or normalized domain routing.

### 1.4 Observability, Telemetry & Phase G Metrics Engine
- `TelemetrySource` + `PerformanceMetric` (`lifecycle.routes.js`) handle slug-based push ingestion (`POST /api/v1/telemetry/ingest/:sourceSlug`) and anomaly threshold signaling to Temporal.
- Phase G added `MetricDefinition`, `MetricObservation` (with `@@unique([projectId, dedupeKey])`), `MetricCollection`, `MetricBaseline`, `MetricComparison`, `ReflectionReport`, and `ReflectionFinding` (`metrics.routes.js`, `reflections.routes.js`), plus `MetricsNormalizationEngine`, `MetricsCollectionEngine` (stub adapters reporting `NOT_CONFIGURED` when credentials missing), and `ReflectionReportGenerator` in `services/ai-engine/app/engines/`.
- `apps/api/src/modules/suggestions/suggestions.routes.js` accepts `errorEvents`, `productSignals`, and `feedbackItems`, and `services/ai-engine/app/engines/suggestions.py` ingests them into Evidence Aggregator alongside `PerformanceMetric`, `EngineeringFinding`, and `LoopEvent`.
- **Gap Found:** No unified integration event pipeline connects Sentry issues -> `EngineeringFinding` / `Suggestion` evidence, PostHog aggregates -> product signals / `MetricObservation`, Prometheus PromQL -> `MetricDefinition` / `MetricObservation`, Vercel deployment events -> `loops/:loopId/deployment` & `ReflectionReport` context, GitHub webhook/sync events -> project activity / PR context, or Slack -> approval/alert notifications.

### 1.5 Temporal & Redis (`services/temporal-worker`, `apps/api/src/config/redis.js`)
- Redis pub/sub (`powerai:events`) + WebSocket hub (`apps/api/src/websocket/hub.js`) broadcast `REALTIME_EVENTS` to org/project channels with in-memory fallback when Redis is off.
- `services/temporal-worker` runs `improvementLoopWorkflow` and modular `*.activities.ts`.
- **Reuse Decision:** Add integration-specific Temporal activities (`syncIntegrationDataActivity`, `processIntegrationEventActivity`, `retryFailedIntegrationEventActivity`, `updateIntegrationHealthActivity`, `discoverMcpToolsActivity`, `testIntegrationConnectionActivity`) alongside existing activities without creating a second workflow engine or altering the main Improvement Loop architecture.

### 1.6 Frontend (`apps/web`)
- `CommandShell.jsx` links to `/integrations` (`IntegrationsPage` currently shows a single Connect form + connected list calling legacy `/integrations/catalog`, `/integrations`, `/integrations/:id/verify`, `/integrations/:id`).
- No `/integrations/[integrationId]` detail view, `/integrations/mcp` MCP server/tool manager, provider capability badges, `NOT_CONFIGURED` / `CONFIGURED` / `FIXTURE` clarity, sync history, or webhook/event inspection exist yet.

---

## 2. Reusable Extension Plan (Phase H)

1. **Schema (`apps/api/prisma/schema.prisma`)**:
   - Extend `IntegrationProvider` (`VERCEL`, `PROMETHEUS`, `SLACK`) and `IntegrationStatus` (`NOT_CONFIGURED`, `CONFIGURED`, `CONNECTING`, `DEGRADED`).
   - Extend `Integration` (`authMethod`, `credentialType`, `scopes`, `healthStatus`, `healthDetails`, `lastSyncedAt`, `lastErrorCode`, `lastErrorMessage`, `metadata`) and keep legacy columns intact.
   - Add `IntegrationProjectBinding`, `IntegrationSyncRun`, `IntegrationWebhook`, `IntegrationEvent`, `MCPServer`, `MCPTool`, and `MCPToolExecution` with strict `organizationId`/`projectId` tenant indexes and idempotency keys.
   - Backward-compat fix in `intelligence.routes.js` & `tasks.routes.js`: resolve stored GitHub credentials prioritizing `CONNECTED` while remaining compatible with existing `CONFIGURED` test tokens so Phases A–F behavior stays intact while newly created integrations strictly start `CONFIGURED`/`NOT_CONFIGURED` until verified.
2. **Backend Integration Platform (`apps/api/src/modules/integrations/`)**:
   - `contracts/`: Adapter interface, normalized event schema (`EVENT_SCHEMA_VERSION = '2.0'`), result envelope, capability & secret-redaction helpers.
   - `integrations.registry.js`: Central extensible registry covering `GITHUB`, `SENTRY`, `POSTHOG`, `VERCEL`, `PROMETHEUS`, `SLACK`, and `MCP` (plus metadata for existing `OPENTELEMETRY` / `DOCKER` catalog entries).
   - `adapters/`: `github/`, `sentry/`, `posthog/`, `vercel/`, `prometheus/`, `slack/`, `mcp/` — supporting validation, connection test (`NOT_CONFIGURED` when credentials missing; deterministic `FIXTURE` mode when explicitly requested/configured; real HTTP probe only when credentials provided), initial/incremental sync, webhook verify & normalization, and explicit `UNSUPPORTED_OPERATION` errors.
   - `integrations.service.js`, `integrations.sync.js`, `integrations.webhooks.js`, `integrations.events.js`, `integrations.health.js`, `mcp.service.js`, `workers/`: Sync engine (cursors, backoff, rate-limit handling), webhook pipeline (`RECEIVED -> SIGNATURE_VALIDATED -> VALIDATED -> NORMALIZED -> QUEUED -> PROCESSED` + dead-letter/retry), downstream bridges to `MetricDefinition`/`MetricObservation`, `EngineeringFinding`, `Suggestion` evidence, Phase G deployment/`LoopEvent`, and Slack notifications (strictly advisory, never auto-approving).
   - Routes mounted cleanly under `/api/v1` preserving existing `/integrations/*` and `/webhooks/github` compatibility while adding full Phase H routes (`/integrations/providers`, `/projects/:projectId/integrations`, `/integrations/:id/{test,connect,disconnect,reconnect,health,sync,sync-history,sync-status,webhooks,events}`, `/webhooks/:providerId`, `/projects/:projectId/integration-events`, `/integration-events/:eventId/retry`, `/integrations/mcp/...`).
3. **Temporal & Frontend**:
   - Add integration activities in `services/temporal-worker/src/activities/integrations.activities.ts` and register in `workers/main.ts`.
   - Upgrade `/integrations` and add `/integrations/[integrationId]` & `/integrations/mcp` in `apps/web` (JavaScript) with explicit `NOT_CONFIGURED` / `CONFIGURED` / `CONNECTED` / `FIXTURE` clarity, masked secret inputs, sync triggers, event logs, and MCP tool allowlists/enable-disable/audited execution.
