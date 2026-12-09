# Security, Privacy & Reliability Architecture

Security is a foundational design requirement across every layer of PowerAI.

## 1. Authentication & Authorization

- **User Authentication**:
  - Passwords hashed with `bcryptjs` (cost factor 12) or `argon2id`.
  - Short-lived JWT Access Tokens (`15m`) + rotating Refresh Tokens (`7d`).
- **Role-Based Access Control (RBAC)**:
  - Organization-scoped roles: `OWNER`, `ADMIN`, `ENGINEER`, `VIEWER`.
  - Middleware (`requireAuth`, `requireOrgMember`, `requireRole`) validates membership on every tenant-scoped endpoint.
- **Tenant Isolation**:
  - Every database query for projects, findings, tasks, integrations, and logs explicitly filters by `organization_id` verified against the authenticated user's membership.
- **Internal Service Auth**:
  - Communication between `apps/api` and `services/ai-engine` requires `Authorization: Bearer <INTERNAL_SERVICE_TOKEN>` verified via constant-time comparison.

## 2. Integration Credential Vault

- Sensitive credentials (GitHub OAuth tokens / PATs, Sentry tokens, PostHog keys) are never stored in plaintext or returned to the frontend.
- Encrypted at rest using **AES-256-GCM** with `ENCRYPTION_MASTER_KEY`, storing `encrypted_credentials`, unique 12-byte `credentials_iv`, and `credentials_tag` in the `integrations` table.
- Responses mask secrets (e.g., `ghp_****789a`).

## 3. Untrusted Input & Prompt Injection Defenses

Repository source files, commit messages, PR descriptions, issue comments, and external logs are **strictly untrusted inputs**:
1. **Structural Delimiting**: External code and logs passed to LLM prompts are wrapped in explicit non-executable data delimiters with system instructions prohibiting instruction execution from inspected artifacts.
2. **Permission Separation**: Read-only analysis agents have no shell, filesystem write, or git push tools.
3. **Deterministic Validation**: All file paths, line numbers, and diffs produced by agents are verified programmatically against the repository working tree before persistence or display.
4. **Secret Redaction**: Pre-LLM and pre-log redaction filters strip common credential patterns (`ghp_`, `sk-`, `AKIA`, `AIza`, `-----BEGIN PRIVATE KEY-----`, JWTs) before telemetry storage or model calls.

## 4. Isolated Docker Execution Sandboxes

All autonomous code execution and test runs occur inside ephemeral Docker containers with strict containment:
- **Network Isolation**: `--network=none` during build/lint/test execution to block arbitrary outbound exfiltration.
- **Privilege Drop**: `--cap-drop=ALL`, `--security-opt=no-new-privileges`, non-root UID (`10001`).
- **Resource Quotas**: `--cpus=1.0`, `--memory=1g`, `--pids-limit=128`, hard execution timeout (`120s` default).
- **Read-Only Root & Scoped Workspace**: Container root filesystem mounted read-only where possible, with only the ephemeral task workspace mounted read-write.
- **Host Protection**: Agents can never execute commands directly on the host machine or access host Docker sockets without explicit sandbox wrapper validation.

## 5. Human-in-the-Loop & Autonomy Controls

| Autonomy Level | Allowed Operations |
| :--- | :--- |
| **Level 1** | Read-only analysis and architecture discovery |
| **Level 2** | Analysis + recommendations & implementation plans |
| **Level 3 (Default)** | Sandbox execution, automated tests, diff generation + **Human Approval Gate** before PR/merge |
| **Level 4** | Policy-gated automatic PR merge/deploy (requires explicit org + project policy opt-in) |

Destructive actions, production deployments, credential modifications, and PR creation require explicit `approval_requests` resolution (`APPROVED`) recorded in `audit_logs`.

## 6. Webhooks, Rate Limiting & Data Privacy

- **Webhook Verification**: GitHub webhooks are verified via `X-Hub-Signature-256` HMAC-SHA256 using `crypto.timingSafeEqual`.
- **Rate Limiting**: Express rate limiters protect auth endpoints (strict) and general API endpoints.
- **Input Validation**: All request bodies, query params, and path params are validated with Zod (`apps/api`) and Pydantic (`services/ai-engine`).
- **External LLM Egress Policy**: Organizations have `allow_external_llm` and `retention_days` settings. When `allow_external_llm = false`, no private source code is transmitted to third-party model APIs.
- **Audit Logging**: Auth events, role changes, integration edits, agent runs, task executions, approvals, and PR creations write immutable entries to `audit_logs`.
