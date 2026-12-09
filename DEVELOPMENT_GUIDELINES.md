# Development Guidelines & Engineering Standards

These guidelines operationalize the 10 Engineering Rules across the PowerAI repository.

## 1. Core Engineering Rules
1. **Think Before Implementing**: Inspect existing code, `PROJECT_PLAN.md`, `ARCHITECTURE.md`, and `IMPLEMENTATION_STATUS.md` before changing files.
2. **Architecture Before Features**: Every module belongs to a defined domain (`auth`, `projects`, `intelligence`, `agents`, `tasks`, `observability`, `testing`, `security`, `improvements`).
3. **Functional Implementation Only**: Never add dead buttons, fake AI outputs, hardcoded analytics metrics presented as real data, or simulated GitHub successes. If an external integration needs credentials, build the real integration boundary and clearly surface its configuration state.
4. **Evidence-Driven Intelligence**: Distinguish `CONFIRMED`, `PROBABLE`, and `HYPOTHESIS`. Every finding must cite verified repository paths/lines or telemetry IDs.
5. **Reliable Execution**: Every agent task has a unique `task_id`, explicit state transitions, error handling, retry policies, timeouts, structured logs, and cancellation support.
6. **Human Control**: Default autonomy is Level 3. Never auto-merge or auto-deploy without explicit policy and approval gates.
7. **Testing Is Mandatory**: Write unit and integration tests for new features; run tests after edits; never mark a phase complete until acceptance criteria pass.
8. **Documentation Evolves With Code**: Update `IMPLEMENTATION_STATUS.md` after every milestone.
9. **Avoid Unnecessary Complexity**: Modular monorepo first; add heavy infra only when justified.
10. **Maintain Continuity**: Resume from the last verified state in `IMPLEMENTATION_STATUS.md`.

## 2. Language & Code Conventions
- **Frontend (`apps/web`)**: JavaScript (ES2022+), Next.js App Router, Tailwind CSS, functional React components, centralized API client (`src/lib/api-client.js`), accessible dark-first design tokens.
- **Backend (`apps/api`)**: Node.js ESM (`"type": "module"`), Express, Prisma ORM, Zod schemas for every request payload, async error wrapper, structured JSON logging.
- **AI Engine (`services/ai-engine`)**: Python 3.11+, FastAPI, Pydantic v2 models, LangGraph state graphs, `ruff` / `pytest`, type annotations on all public functions.

## 3. Multi-Level Testing Pyramid
1. **Unit Tests**: Pure domain logic, crypto vault, AST parsers, evidence verifier, model router fallback (`vitest` / `node:test`, `pytest`).
2. **Integration Tests**: Express API routes + RBAC + tenant isolation + Prisma/DB interactions + FastAPI internal endpoints.
3. **End-to-End Tests**: Full lifecycle workflow verification with Playwright and real/local git repositories.
4. **Agent Evaluation**: Representative benchmark repositories with known defects tracking precision, recall, root-cause accuracy, test validity, and execution cost.
5. **Security Tests**: Cross-tenant access denial, invalid JWT/webhook signatures, secret redaction, sandbox containment checks.
