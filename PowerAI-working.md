# PowerAI --- Platform Architecture, Features & Working Guide

> **Purpose of this document:** Explain PowerAI to a developer, product
> owner, technical reviewer, or new team member who has not followed the
> project from the beginning. It describes the product vision,
> architecture, technology stack, feature set, improvement lifecycle,
> completed implementation phases, current development direction, and
> important limitations.
>
> **Status note:** This document reflects the project information and
> implementation reports available as of **8 December 2026**. It
> distinguishes implemented and locally verified capabilities from
> fixture-backed behaviour, unconfigured integrations, and planned
> roadmap items. Always consult the latest phase implementation report
> and repository documentation before treating a capability as
> production-ready.

------------------------------------------------------------------------

## 1. What is PowerAI?

**PowerAI is an AI Software Improvement Platform.**

It is being designed to connect to an existing software application,
build an understanding of its codebase and available operational
context, identify engineering and product improvement opportunities,
explore possible solutions, implement approved code changes in an
isolated environment, and evaluate whether those changes actually
improved the application.

PowerAI is not intended to be just another AI chatbot that answers
programming questions or generates a code snippet on request. Its
broader purpose is to coordinate an ongoing software improvement
process.

A useful one-sentence description is:

> **PowerAI brings application context, engineering intelligence,
> AI-assisted implementation, human review, and outcome measurement into
> one continuous improvement system.**

### 1.1 The problem PowerAI is addressing

A modern application can contain many different types of problems:

-   A checkout endpoint becomes slow.
-   Some users encounter payment errors.
-   Registration or checkout has a high abandonment rate.
-   A recent code change introduces a regression.
-   A service consumes too much memory.
-   A feature is confusing to users.
-   A dependency has a known security vulnerability.
-   A deployment fails.
-   A code module becomes difficult to maintain.

In a typical development team, information about these issues is spread
across different tools and people.

  -----------------------------------------------------------------------
  Problem or information  Example tool or source  What it can contribute
  area                                            
  ----------------------- ----------------------- -----------------------
  Source code and version GitHub                  Repository files,
  history                                         branches, commits, pull
                                                  requests and reviews

  Application errors      Sentry                  Exceptions, error
                                                  groups, regressions and
                                                  stack traces

  User behaviour and      PostHog                 Events, funnels,
  product analytics                               conversion and usage
                                                  trends

  Deployment and hosting  Vercel                  Build and deployment
                                                  history and status

  Infrastructure and      Prometheus              CPU, memory, latency,
  service metrics                                 throughput and alerts

  Team communication      Slack                   Authorized operational
                                                  discussions and
                                                  incident context

  Code investigation      Repository analysis,    Code structure,
                          IDEs and coding agents  dependencies, affected
                                                  files and possible
                                                  changes
  -----------------------------------------------------------------------

Each source sees a different part of the application. PowerAI aims to
bring the relevant evidence together so it can investigate problems with
better context.

**Important:** PowerAI must not assume that every project uses all these
platforms. A project may use only GitHub, may use several monitoring
providers, or may have no external monitoring at all. PowerAI must adapt
its analysis to the information that is actually available.

------------------------------------------------------------------------

## 2. Product principles

The platform is being built around several important principles.

### 2.1 Evidence before conclusions

PowerAI should distinguish between:

-   **Observed facts:** Directly supported by measurements, source
    files, provider events, test results or other evidence.
-   **Probable explanations:** Supported by some evidence but not yet
    conclusively established.
-   **Hypotheses:** Plausible ideas that need investigation or
    validation.

A code pattern that might cause slow requests is not the same as a
measured production latency regression.

### 2.2 Source-aware intelligence

PowerAI should know which sources a project has selected, configured,
connected and successfully synchronized. It should also know which
evidence categories are missing or stale.

### 2.3 Source-code-only support

External integrations are optional. A user who connects a repository but
skips Sentry, PostHog, Prometheus, Vercel and Slack must still be able
to use PowerAI.

In source-code-only mode, PowerAI can inspect code, dependencies, tests,
architecture patterns and potential risks. It cannot claim to know real
production latency, traffic, error rates, user conversion or
infrastructure utilisation unless those measurements are supplied from
another valid source.

### 2.4 Human-supervised engineering

PowerAI can prepare code changes and validate them in an isolated
sandbox. Privileged actions such as publishing changes, merging or
deploying must respect the approval and permission model. It must not
silently push unreviewed AI-generated changes into production.

### 2.5 Honest outcome measurement

A successful code edit does not automatically mean a successful
deployment. A successful deployment does not automatically prove product
impact. PowerAI must preserve those distinctions.

### 2.6 Durable workflows

Improvement work may take minutes, hours or days. It must survive worker
restarts, wait for approvals, support pause and resume, and preserve
execution history.

------------------------------------------------------------------------

## 3. How PowerAI works: the end-to-end picture

Consider an e-commerce application built with React, Node.js and a
database.

Suppose its checkout API has become slower.

An illustrative investigation might look like this:

1.  **Connect the project:** The user connects a GitHub repository and
    optionally selects monitoring, analytics, deployment and
    communication providers.
2.  **Understand the application:** PowerAI inspects the repository and
    builds engineering context about its modules, routes, dependencies,
    data models and tests.
3.  **Collect available evidence:** If Prometheus is connected and
    correctly configured, PowerAI may retrieve latency metrics. If
    Sentry is connected, it may retrieve relevant errors. If PostHog is
    connected, it may retrieve funnel information.
4.  **Detect an opportunity:** A real metric comparison might show
    checkout latency rising from 300 ms to 1,200 ms. That is an observed
    regression if the measurements and comparison are valid.
5.  **Generate a suggestion:** PowerAI creates an evidence-backed
    suggestion to investigate checkout latency, including supporting
    evidence and uncertainty.
6.  **Explore solutions:** It examines relevant code and compares
    possible approaches, such as query optimisation, caching or
    refactoring.
7.  **Implement an approved approach:** The coding agent works in an
    isolated sandbox, modifies files, runs tests and records the
    resulting diff.
8.  **Human review:** The developer reviews the proposed changes and
    explicitly approves or rejects the relevant privileged action.
9.  **Publish and deploy:** PowerAI can use the approved publishing
    workflow and track deployment status from a configured deployment
    source.
10. **Measure and reflect:** It compares post-deployment observations
    with an appropriate baseline and produces a reflection report.

The numbers in this example are illustrative, not a claim about a live
PowerAI customer application.

### 3.1 What if no monitoring tools are connected?

PowerAI should not stop working.

With a repository alone, it can still investigate:

-   Project and module structure.
-   API routes, controllers and services.
-   Database models and query patterns.
-   Authentication and authorization logic.
-   Dependency versions and package configuration.
-   Existing tests and test configuration.
-   Code duplication and complexity.
-   Error-handling patterns.
-   Potential security weaknesses.
-   Potential N+1 query patterns or other code-level performance risks.

It can say:

> The checkout service performs multiple database operations in the
> request path. This may create a performance bottleneck under load.
> Runtime measurements are not currently available, so the actual
> production impact has not been verified.

It must not say:

> The checkout API currently takes 900 ms.

unless a real measurement supports that statement.

### 3.2 Source code and runtime evidence are different

  -----------------------------------------------------------------------
  Question                Source code can help    Runtime or external
                          answer                  evidence needed
  ----------------------- ----------------------- -----------------------
  Which modules exist?    Yes                     No

  Which routes call a     Often, through          Sometimes, for dynamic
  service?                repository analysis     behaviour

  Are there repeated code Yes                     No
  patterns?                                       

  Is a dependency version Version information     No runtime metric
  potentially vulnerable? helps; vulnerability    required
                          intelligence may also   
                          be needed               

  What is the actual      No                      Yes
  production API latency?                         

  How many users abandon  No                      Yes, product analytics
  checkout?                                       

  What is the production  No                      Yes, error monitoring
  error rate?                                     or telemetry

  How much memory is the  No                      Yes, infrastructure
  service using?                                  metrics

  Did a deployment        Repository history      Deployment provider or
  succeed?                alone is insufficient   deployment system
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 4. Project onboarding and data-source awareness

The project needs a clear way to declare which tools its team uses.

The intended onboarding experience is:

1.  Create a project.
2.  Select the data-source platforms the team uses.
3.  Connect selected platforms now or choose to configure them later.
4.  Connect the source-code repository.
5.  Analyse the repository.
6.  Build an initial project context profile.
7.  Show what PowerAI can currently investigate and what evidence is
    missing.

### 4.1 Selecting a provider is not connecting it

These are separate states:

-   **Not selected:** The user has not declared that they use the
    provider.
-   **Selected:** The user says the project uses the provider and wants
    it available.
-   **Not configured:** The provider has been selected but credentials
    or configuration have not been supplied.
-   **Configured:** Credentials or settings have been saved, but a
    successful connection test may not yet have occurred.
-   **Connecting:** A connection check is in progress.
-   **Connected:** The provider has been successfully verified.
-   **Degraded or error:** The provider is configured but its connection
    or synchronization is not healthy.
-   **Fixture-backed:** The capability is being exercised with local
    fixtures rather than a live external account.

Saving a token must not automatically mark an integration as connected.

### 4.2 Provider categories

The initial provider catalogue includes the following categories:

  -----------------------------------------------------------------------
  Category                Example provider        Main information
  ----------------------- ----------------------- -----------------------
  Source code and version GitHub                  Files, commits,
  control                                         branches, pull
                                                  requests, reviews and
                                                  releases

  Application monitoring  Sentry                  Exceptions, error
                                                  groups, regressions and
                                                  stack traces

  Product analytics       PostHog                 Events, funnels,
                                                  conversion and
                                                  user-behaviour trends

  Infrastructure          Prometheus              CPU, memory, latency,
  monitoring                                      throughput and alerts

  Deployment and hosting  Vercel                  Build status,
                                                  deployment history and
                                                  failures

  Team communication      Slack                   Authorized operational
                                                  and incident
                                                  discussions

  Extensible tools        MCP servers             Discoverable tools and
                                                  external capabilities
                                                  under permission
                                                  controls
  -----------------------------------------------------------------------

The provider catalogue should be extensible. The listed platforms are
examples and an initial set, not a claim that every possible provider is
supported.

### 4.3 The project data-source profile

PowerAI needs a project-level view of what evidence is actually
available.

Example:

  -----------------------------------------------------------------------
  Provider                Project state           Evidence category
  ----------------------- ----------------------- -----------------------
  GitHub                  Connected               Source code available

  Sentry                  Connected               Application errors
                                                  available

  PostHog                 Not selected            Product analytics
                                                  unavailable

  Prometheus              Selected, not           Infrastructure metrics
                          configured              not configured

  Vercel                  Connected               Deployment information
                                                  available

  Slack                   Not selected            Team communication
                                                  unavailable
  -----------------------------------------------------------------------

The profile should also track last successful sync, last attempted sync,
data freshness, errors, project binding and supported capabilities.

A provider can be connected but stale. In that case, PowerAI must not
describe its data as current.

### 4.4 Source-code-only, connected-data and hybrid modes

These modes describe the evidence available to the analysis, not merely
what the user selected.

-   **SOURCE_CODE_ONLY:** Repository and local project evidence are
    available, but external operational evidence is not.
-   **CONNECTED_DATA:** Relevant external data sources are available and
    successfully connected.
-   **HYBRID:** Repository evidence and one or more external evidence
    categories are available together.

The system should derive the effective mode from real availability and
freshness.

### 4.5 Evidence availability states

For each evidence category, PowerAI should be able to report states such
as:

-   AVAILABLE
-   PARTIALLY_AVAILABLE
-   STALE
-   NOT_CONFIGURED
-   NOT_SELECTED
-   UNSUPPORTED
-   FAILED

Missing optional providers should not crash the analysis or block
repository inspection.

------------------------------------------------------------------------

## 5. Application understanding: how PowerAI analyses a repository

GitHub provides access to repository content and version-control
information. It does not automatically explain every aspect of how an
application behaves in production.

PowerAI's repository analysis should build context from the actual
contents of the cloned or connected project.

Depending on the repository and implemented analysis tools, useful
context includes:

-   Directory and file structure.
-   Frontend and backend frameworks.
-   Package manifests and dependencies.
-   API routes and controllers.
-   Services and module relationships.
-   Database models and schemas.
-   Authentication and authorization logic.
-   Tests and test configuration.
-   Configuration and environment patterns.
-   Relevant source snippets.
-   Existing engineering findings.
-   Prior suggestions, solutions and execution history.

The project has implementation components that build coding and solution
context, including `SolutionContextBuilder`, `CodingContextBuilder`,
`RepositoryInspector` and `ChangePlanner`.

The implementation reports establish repository inspection and context
gathering. They do not, by themselves, prove that PowerAI has a complete
semantic understanding of every code path, a comprehensive AST index, or
a fully populated knowledge graph. Those capabilities should only be
claimed when implemented and verified.

### 5.1 A simplified example

For an e-commerce repository, PowerAI might identify:

``` text
Project: E-commerce Platform

Frontend:
  React

Backend:
  Node.js / Express

Database:
  MongoDB

Important areas:
  Authentication
  Products
  Cart
  Checkout
  Payments

Repository context:
  Routes and controllers
  Services
  Models
  Dependencies
  Tests
```

This is an illustrative representation. The actual profile must be
derived from the repository, not hardcoded.

### 5.2 How this context is used

When a checkout issue is detected, the system can use repository context
to locate relevant routes, services, models, dependencies and tests. It
can then investigate the code related to the evidence.

Repository context helps explain where a problem might originate.
Runtime telemetry helps establish whether the problem is occurring in
the running application.

------------------------------------------------------------------------

## 6. Suggestions: how PowerAI identifies what should improve

The Phase D Suggestions Engine is designed to aggregate evidence and
produce structured improvement opportunities.

The reported evidence inputs include:

-   Performance metrics.
-   Application error events.
-   Application profile information.
-   Security findings.
-   Test executions.
-   Engineering findings.
-   Improvement goals, loops and loop events.
-   Product signals.
-   Feedback items.

The engine includes these conceptual components:

1.  **EvidenceAggregator:** Collects relevant evidence from available
    sources.
2.  **OpportunityDetector:** Identifies and filters potential
    improvement opportunities.
3.  **ImpactConfidenceScorer:** Evaluates priority, evidence strength
    and confidence.
4.  **StructuredSuggestionGenerator:** Produces structured suggestions,
    deduplicates them and preserves evidence references.

Suggestions use certainty classifications:

-   **CONFIRMED:** Evidence supports the finding at the stated level.
-   **PROBABLE:** Evidence makes the finding plausible, but it needs
    further confirmation.
-   **HYPOTHESIS:** A possible issue or opportunity that needs
    investigation.

These labels must not be interpreted as proof of root cause. For
example, a confirmed latency regression is not automatically a confirmed
explanation of why latency increased.

### 6.1 Example suggestion

**Suggestion:** Investigate checkout API latency.

**Evidence:** - A metric comparison reports an increase from 300 ms to
1,200 ms. - A relevant engineering finding points to the checkout
module. - A recent observation indicates a regression.

**Next step:** Investigate the affected code and compare possible
explanations.

This is an illustrative example, not a live PowerAI finding.

A human can accept or dismiss a suggestion. The suggestion engine should
not silently turn every finding into a coding task.

------------------------------------------------------------------------

## 7. Solutions exploration: deciding how to improve

After a suggestion is accepted, the Phase E Solutions Exploration Engine
investigates possible approaches.

Its reported responsibilities include:

-   Building context from the suggestion and its evidence.
-   Inspecting relevant workspace files and snippets.
-   Considering frameworks, dependencies, API routes and database
    entities.
-   Using related engineering findings and prior proposals where
    available.
-   Generating one justified approach or multiple alternatives.
-   Checking whether referenced files exist in the workspace.
-   Comparing alternatives using explainable criteria.
-   Recording uncertainty and limitations.
-   Waiting for a human to select or reject a proposal.

### 7.1 Example comparison

  -----------------------------------------------------------------------
  Approach                Potential benefit       Potential risk
  ----------------------- ----------------------- -----------------------
  Optimise database       Reduce unnecessary      May require query or
  queries                 database work           schema changes

  Introduce caching       Reduce repeated work    Cache invalidation and
                                                  stale data risks

  Refactor checkout       Improve separation of   Broader regression
  processing              responsibilities        surface
  -----------------------------------------------------------------------

The comparison can consider goal alignment, confidence, effort,
complexity, regression risk, maintainability, scalability and security.

A numerical score is decision support, not proof that a solution will
work.

**Important terminology distinction:** A proposal whose file paths have
been verified is not necessarily a solution whose behaviour has been
proven. File/path verification and execution validation are different
things.

------------------------------------------------------------------------

## 8. Autonomous coding agent: how PowerAI changes code

Phase F introduced the coding-agent architecture.

The reported components include:

-   `CodingContextBuilder`
-   `RepositoryInspector`
-   `ChangePlanner`
-   `PatchApplier`
-   `PatchVerifier`
-   `CodeGenerationAgent`
-   `CodingRecoveryManager`
-   `CodingExecutionManager`

The agent can inspect source code, plan changes, apply multi-file
patches, verify modifications and attempt bounded repairs.

### 8.1 Isolated execution

The intended flow is:

``` text
Original Repository
       |
       v
Create Isolated Sandbox Copy
       |
       v
Inspect Source Code
       |
       v
Plan Changes
       |
       v
Modify Files in Sandbox
       |
       v
Run Tests Against Modified Sandbox
       |
       v
Inspect Diff and Results
       |
       v
Create Local Git Commit
       |
       v
Request Required Approval
       |
       v
Publish Approved Changes
```

A critical earlier defect was that tests could run against the original
workspace rather than the modified sandbox. Phase F reports that this
was corrected: the test runner accepts the task directory or sandbox
identifier and refuses to test the original repository in that execution
path.

### 8.2 Docker sandbox restrictions

The reported sandbox image and execution restrictions include:

-   Non-root execution.
-   No network access.
-   Dropped Linux capabilities.
-   No-new-privileges.
-   Read-only root filesystem.
-   Temporary filesystem mounts.
-   CPU, memory and process limits.
-   Execution timeouts.
-   No host credentials or Docker socket mounted into the sandbox.
-   Allowlisted commands.

The purpose is to limit the impact of code generated or executed by the
agent.

### 8.3 What has and has not been proven

The Phase F report describes real source modifications in disposable
test repositories and sandbox-based test execution. It also notes that
deterministic transformations were used when no live LLM was configured.

That verifies important parts of the engineering pipeline. It does
**not** prove that a configured LLM can reliably solve arbitrary
real-world software engineering tasks. Live LLM configuration and deeper
testing remain separate work.

------------------------------------------------------------------------

## 9. Human review, publishing and deployment

PowerAI is intended to be a human-supervised engineering system.

The workflow distinguishes:

-   Local sandbox changes.
-   Local Git commits.
-   Remote branch publishing.
-   Pull request creation or updates.
-   Pull request approval and merging.
-   Actual deployment.

A branch or pull request is not a deployment.

A deployment event must come from a valid deployment system or another
configured and verified source. For example, Vercel deployment events
can be mapped to deployment lifecycle states.

Privileged operations must follow the existing approval, authorization
and audit controls. Rejection must prevent the associated publishing
action. Approval must be explicit and recorded.

PowerAI should never silently treat a generated patch, local commit or
open pull request as deployed code.

------------------------------------------------------------------------

## 10. Metrics, regression detection and reflection

Phase G introduced the production-metrics and reflection architecture.

The reported metric capabilities include:

-   Metric normalization.
-   Metric collection.
-   Baseline management.
-   Metric comparison.
-   Regression detection.
-   Reflection report generation.

Metric categories include performance, reliability, product UX,
engineering quality and infrastructure.

### 10.1 Baselines

A baseline represents a comparison point for a metric. Depending on the
configured aggregation method and available observations, the system can
support methods such as:

-   Single point.
-   Window average.
-   Rolling average.
-   Median.
-   Percentile.

If there is not enough evidence to establish a baseline, PowerAI must
represent that state as unavailable or insufficient data. It must not
invent a baseline value.

### 10.2 Direction-aware comparison

Not every metric improves in the same direction.

-   Lower latency is usually better.
-   Lower error rate is usually better.
-   Higher availability is usually better.
-   Higher conversion may be better, depending on the goal.
-   Higher memory use is not necessarily better.

Comparisons must respect the metric definition and desired direction.

### 10.3 Reflection dimensions

The reflection engine separates several outcomes:

-   Implementation outcome.
-   Technical outcome.
-   Deployment outcome.
-   Product outcome.
-   Overall outcome.

For example, a change can pass tests but remain undeployed. A deployed
change can show mixed metrics. A deployed change can have no available
post-deployment observations.

The system must distinguish:

-   Implementation successful.
-   Technical validation passed.
-   Deployment not yet verified.
-   Deployment verified.
-   Product impact verified.
-   Product impact unverified.
-   Regression detected.

A successful implementation does not prove product impact.

------------------------------------------------------------------------

## 11. Integration ecosystem: what each platform contributes

### GitHub

Provides repository and version-control context: files, commits,
branches, pull requests, reviews and releases. It is central to
source-code access and publishing workflows.

### Sentry

Provides application error and exception information. This can help
connect a runtime error to relevant source code and engineering
findings.

### PostHog

Provides product analytics such as events, funnels and conversion
trends. This can help investigate how users interact with features.

### Vercel

Provides deployment information, including deployment creation, success,
failure and cancellation states.

### Prometheus

Provides infrastructure and service metrics through configured queries
and alerting data. The exact metrics available depend on the user's
Prometheus setup and instrumentation.

### Slack

Can provide authorized team and operational context and can receive
notifications. Slack messages must not be allowed to bypass engineering
approval controls.

### MCP

The Model Context Protocol provides a standard way to discover and
interact with external tools. PowerAI's reported MCP architecture
includes server checks, JSON-RPC tool discovery, JSON Schema input
validation, allowlists, confirmation requirements and audited execution.

MCP is not simply another monitoring provider. It is an extensible tool
interface.

### 11.1 Integration architecture

Phase H reports an extensible provider registry and adapter interface,
shared integration services, credential vault reuse, project bindings,
synchronization runs, normalized events and webhook processing.

The system includes security controls such as encrypted credentials,
masked secrets, redaction, signature verification where supported,
replay protection where applicable, event deduplication and
tenant/project scoping.

A provider's availability in the catalogue does not mean a user's
account is connected. The implementation report must distinguish fixture
verification from real external verification.

------------------------------------------------------------------------

## 12. How the technologies communicate

PowerAI uses service APIs, database access, workflow activities and
events to coordinate its components.

A simplified request flow for generating suggestions is:

``` text
Next.js Frontend
       |
       | User requests suggestions
       v
Node.js / Express API
       |
       | Authentication, authorization,
       | project context and coordination
       v
PostgreSQL via Prisma
       |
       | Retrieve project records and evidence
       v
Python / FastAPI AI Engine
       |
       v
Suggestions Engine
       |
       | Aggregate evidence, detect opportunities,
       | score confidence and prepare suggestions
       v
Node.js / Express API
       |
       | Persist results and audit records
       v
PostgreSQL
       |
       v
Next.js Frontend
       |
       | Display suggestions
       v
User
```

For long-running improvement loops, Temporal coordinates durable
execution and invokes activities. LangGraph is used for reasoning
workflows within AI-engine tasks. Redis distributes events and realtime
updates. PostgreSQL remains the persistent business-data source.

### 12.1 Responsibilities at a glance

  Technology     Main responsibility in PowerAI
  -------------- -----------------------------------------------------------
  Next.js        Web application, pages, navigation and frontend rendering
  React          Reusable UI components and interactive interfaces
  Tailwind CSS   UI styling
  Node.js        Server-side JavaScript runtime
  Express.js     Control-plane APIs and business coordination
  Python         AI-engine and analysis implementation
  FastAPI        HTTP interface for Python services
  LangGraph      Structured AI reasoning and tool workflows
  Temporal       Durable, long-running workflow orchestration
  PostgreSQL     Persistent application and lifecycle data
  Prisma         Database schema and application-level database access
  Redis          Fast event distribution and pub/sub
  Docker         Isolated execution environment for coding tasks

### 12.2 LangGraph versus Temporal

These technologies have different responsibilities.

**LangGraph = reasoning workflow.**

It coordinates the reasoning steps within an AI task, such as gathering
context, analysing evidence, exploring a solution or producing a
structured result.

**Temporal = durable process orchestration.**

It coordinates work that continues over time, waits for external events
or approvals, retries activities and recovers after worker
interruptions.

A LangGraph task may run as part of a Temporal activity. They complement
each other rather than replace one another.

### 12.3 PostgreSQL, Prisma and Redis

-   **PostgreSQL:** The persistent source of truth for business records
    and lifecycle history.
-   **Prisma:** The application data-access layer and schema/migration
    tooling.
-   **Redis:** Fast messaging and event distribution. It is not the
    permanent source of business records.

### 12.4 Docker

Docker provides the isolated environment in which the coding agent can
modify and test project copies. Its restrictions help protect the user's
original repository and host environment.

------------------------------------------------------------------------

## 13. The Improvement Loop

The improvement loop is the central product concept.

A simplified lifecycle is:

``` text
OBSERVE
  |
  v
UNDERSTAND
  |
  v
DETECT OPPORTUNITY
  |
  v
GENERATE SUGGESTION
  |
  v
EXPLORE SOLUTIONS
  |
  v
SELECT APPROACH
  |
  v
IMPLEMENT IN SANDBOX
  |
  v
VALIDATE
  |
  v
HUMAN REVIEW
  |
  v
PUBLISH / CREATE PR
  |
  v
DEPLOYMENT TRACKING
  |
  v
MEASURE OUTCOME
  |
  v
REFLECT
  |
  v
CONTINUE OBSERVATION
```

The core building blocks for many of these stages were implemented in
Phases B--H. Phase I is intended to coordinate them into a persistent,
scheduled and event-driven process.

A loop should be controllable. Users need to pause, resume, cancel an
execution, stop future scheduled runs or archive a loop without
confusing those actions.

It should also have execution budgets, concurrency limits, retry
policies and clear failure states so it cannot consume resources
indefinitely or repeatedly create the same work.

------------------------------------------------------------------------

## 14. Development phases and implementation history

The project has been built incrementally. The following summaries
reflect the implementation reports available for each phase.

### Phase A --- Implementation audit and gap analysis

**Status: Completed**

The existing codebase and infrastructure were audited. The team
documented what was already implemented, what was incomplete and which
architectural gaps needed to be addressed.

Important findings included: - A real LangGraph StateGraph existed, but
parts of the reasoning flow were deterministic or single-pass. - The
coding workflow had sandbox and Git foundations but did not yet perform
full autonomous source modification. - A critical test-execution path
was running tests against the original repository instead of the
modified sandbox copy. - GitHub PR creation existed but depended on
branch publishing. - Some external observability adapters were
missing. - The sandbox Docker image had not yet been built.

The result was `GAP_ANALYSIS.md` and a clearer implementation plan.

### Phase B --- Improvement lifecycle database

**Status: Completed**

Established persistent records for the improvement lifecycle.

Reported models include: - `ImprovementGoal` - `ImprovementLoop` -
`LoopExecution` - `LoopEvent` - `Suggestion` - `SolutionProposal` -
`MetricBaseline`

The phase also added lifecycle enums, event contracts, a loop state
machine and APIs for goals, loops, transitions and baselines.

**Why it matters:** PowerAI needs durable records of what it is trying
to improve, what it found, what it proposed and what happened.

### Phase C --- Temporal workflow infrastructure

**Status: Completed and locally verified**

Introduced a Temporal worker and durable improvement-loop workflow.

Reported capabilities include: - Workflow start and query. - Signals for
telemetry, pause, resume, approval, rejection, cancellation and
configuration changes. - Durable timers. - Activity coordination. -
Worker health and graceful shutdown. - Recovery after worker restart.

The report describes a live local test in which a worker was stopped and
restarted while a workflow was running, and the workflow recovered.

**Why it matters:** Improvement work can continue across interruptions
and wait for human action.

### Phase D --- Evidence-based Suggestions Engine

**Status: Completed and locally verified**

Built the evidence aggregation and suggestion-generation system.

Reported capabilities include: - Evidence collection from multiple
internal record categories. - Opportunity detection and noise
suppression. - Confidence and impact classification. - Evidence
references. - Suggestion deduplication. - Suggestion status management.

The report describes local full-stack verification with persisted
evidence references and generated suggestions.

**Why it matters:** PowerAI can turn available engineering and product
evidence into structured opportunities.

### Phase E --- Solutions Exploration Engine

**Status: Completed and locally verified**

Built the system that explores how an accepted suggestion could be
addressed.

Reported capabilities include: - Context gathering from relevant
repository files and project records. - Single-approach or
multiple-alternative generation. - File/path validation. - Explainable
solution comparison. - Risk, effort, complexity and maintainability
considerations. - Human selection and rejection. - Proposal history and
superseding.

The report describes local verification of single- and multi-solution
cases and confirmation that exploration did not automatically create
coding tasks.

**Important limitation:** Verifying that a referenced file exists does
not prove that a proposed fix works.

### Phase F --- Autonomous Coding Agent

**Status: Completed and locally verified**

Introduced actual source modification in an isolated sandbox.

Reported capabilities include: - Repository and coding context
construction. - Change planning. - Multi-file patch application. - Patch
verification. - Bounded repair attempts. - Docker sandbox execution. -
Tests against the modified sandbox. - Local Git branch and commit
creation. - Approval-gated publishing.

The report describes successful and failing disposable-repository tests,
including verification that the original repository remained unchanged.

**Important limitation:** Deterministic fallback transformations were
used where no live LLM was configured. The pipeline was exercised, but
open-ended LLM coding quality was not established by those tests.

### Phase G --- Production metrics and reflection engine

**Status: Completed and locally verified with fixtures**

Introduced metric normalization, collection, baselines, comparisons,
regression detection and reflection reports.

Reported capabilities include: - Multiple metric categories. - Different
baseline aggregation methods. - Direction-aware metric comparisons. -
Regression detection. - Secondary regression tracking. - Reflection
across implementation, technical, deployment, product and overall
outcomes. - Explicit distinction between deployed and not-deployed
changes.

The report describes local observations and simulated deployment
updates. It also verifies that product impact remains unverified when
there is no actual production evidence.

**Important limitation:** Local fixture observations and simulated
deployment events are not real production telemetry or proof of customer
impact.

### Phase H --- Integrations and observability ecosystem

**Status: Completed according to the 8 December 2026 implementation
report; external live accounts remain unconfigured or unverified**

Phase H extended the existing integration architecture.

Reported work includes: - Unified provider registry and adapter
contracts. - GitHub, Sentry, PostHog, Vercel, Prometheus, Slack and MCP
adapters. - Reuse of the encrypted credential vault. - Integration
project bindings. - Sync runs and cursors. - Normalized provider
events. - Webhook signature and replay protections where supported. -
Event deduplication and retry handling. - MCP tool discovery, schema
validation, allowlists, confirmation and audit records. - Integration
catalogue and provider detail pages. - MCP management interface. -
Connections from provider data into existing findings, metrics, loop
events and workflows.

The Phase H report records automated tests and local infrastructure
validation. It explicitly classifies provider tests as fixture-backed
where real external accounts and credentials were not available.

**Important limitation:** Implemented adapters are not the same as
verified live connections. Scheduled recurring orchestration was
identified as work for Phase I.

### Phase I --- Continuous Improvement Orchestrator

**Status: Next major orchestration phase; implementation report not yet
supplied in the project context**

Phase I is intended to connect the existing engines into one durable
lifecycle.

Its planned responsibilities include: - Scheduled and event-driven
observation. - Integration event routing and coalescing. - Suggestion
and solution orchestration. - Coding execution under the correct
authorization. - Human approval waits. - Publishing and deployment
tracking. - Post-deployment metrics and reflection. - Execution budgets
and failure recovery. - Loop management and realtime command-centre
views.

The goal is to make the existing capabilities operate as one coherent,
persistent improvement process.

### Phase J --- Knowledge Graph and long-term engineering memory

**Status: Proposed roadmap item; not established as implemented**

The intended direction is to strengthen PowerAI's understanding of
relationships between modules, services, database entities, APIs,
dependencies, findings, decisions and previous changes.

A more complete engineering memory could help PowerAI connect a new
issue to related historical issues, architecture decisions and previous
fixes.

The precise design and implementation should be established in that
phase rather than assumed to exist now.

### Phases K--M --- Further product expansion

**Status: Proposed roadmap items**

The current high-level roadmap identifies: - **Phase K:** Advanced AI
engineering capabilities. - **Phase L:** Unified PowerAI Command
Center. - **Phase M:** Platform integration and completion.

These are planning labels, not evidence that those features have already
been implemented. Their exact scope should be documented when those
phases are formally defined.

------------------------------------------------------------------------

## 15. What is working, what is fixture-backed, and what remains unverified?

This distinction is essential for anyone evaluating PowerAI.

  -----------------------------------------------------------------------
  Capability              Reported state          Important qualification
  ----------------------- ----------------------- -----------------------
  Improvement lifecycle   Implemented             Phase B
  database                                        

  Temporal workflow       Locally verified        Phase C; worker
  infrastructure                                  recovery tested locally

  Suggestions engine      Locally verified        Phase D; evidence and
                                                  suggestion flow tested

  Solutions exploration   Locally verified        Phase E; file
                                                  verification is not
                                                  proof of solution
                                                  correctness

  Coding agent            Locally verified        Phase F; deterministic
                                                  fallback used when no
                                                  live LLM was configured

  Docker sandbox          Built and tested        Phase F; isolated
                                                  execution restrictions
                                                  reported

  Metrics and reflection  Implemented and locally Phase G; not proof of
  architecture            fixture-verified        real production impact

  Integration ecosystem   Implemented and locally Phase H; live external
                          fixture-verified        provider verification
                                                  is distinct

  Live LLM reasoning and  Not established as      Requires provider
  coding                  configured/verified     configuration and
                                                  deeper testing

  Real production         Not established as      Requires actual
  telemetry               verified                connected and
                                                  instrumented
                                                  applications

  Real deployment impact  Not established as      Requires real
                          verified                deployment and
                                                  post-deployment
                                                  measurements

  Continuous end-to-end   Phase I scope           Must be assessed from
  orchestration                                   the Phase I
                                                  implementation report

  Knowledge graph and     Proposed                Phase J roadmap item
  long-term memory                                
  -----------------------------------------------------------------------

### 15.1 Local verification is valuable, but it has limits

Local tests can establish that: - APIs work with the local database. -
State transitions behave as expected. - Temporal workflows can
recover. - Fixture events are processed. - Sandbox execution is
isolated. - Test results and diffs are recorded. - The frontend
builds. - Tenant and project boundaries are enforced in tested
scenarios.

They do not automatically establish that: - Every external provider
works against a real account. - A live LLM can solve arbitrary tasks
reliably. - Production telemetry is correctly instrumented. - Every
application's architecture is fully understood. - A real deployment
improved customer outcomes.

PowerAI should communicate these distinctions in its UI and
documentation.

------------------------------------------------------------------------

## 16. Example: how the system should handle different project setups

### Scenario A --- GitHub only

A small team connects its repository and skips every optional provider.

PowerAI can: - Inspect the repository. - Identify frameworks and
dependencies. - Analyse routes, services and models. - Inspect tests. -
Detect code-level issues and potential risks. - Generate evidence-backed
code suggestions. - Explore solutions. - Modify a sandbox copy and run
tests. - Prepare changes for review.

PowerAI cannot claim: - Real production latency. - Actual production
error rate. - User funnel abandonment. - Infrastructure CPU or memory
usage. - Verified deployment outcome without deployment evidence.

### Scenario B --- GitHub and Sentry

The team connects the repository and Sentry.

PowerAI can combine: - Source-code context. - Error groups and
exceptions. - Relevant stack traces and issue information. - Engineering
findings created from supported Sentry data.

It can investigate whether errors relate to specific modules or source
locations, subject to the quality and completeness of the provider data.

### Scenario C --- GitHub, Sentry, PostHog, Prometheus and Vercel

PowerAI has a broader view: - GitHub provides source code and change
history. - Sentry provides application errors. - PostHog provides
product behaviour. - Prometheus provides service and infrastructure
metrics. - Vercel provides deployment status.

PowerAI can correlate evidence across these areas where identifiers,
timestamps, environments and project bindings make that correlation
valid.

It must not assume that two records are related simply because they
occurred around the same time.

### Scenario D --- A provider is selected but not connected

The project owner selects Prometheus during onboarding but has not
supplied credentials.

PowerAI should show: - Prometheus: selected, not configured. -
Infrastructure metrics: unavailable. - What configuring Prometheus would
enable.

The rest of the project analysis must continue normally.

### Scenario E --- A connected provider stops syncing

PowerAI should mark the source as stale or degraded, preserve historical
records, explain the freshness limitation and avoid treating old
observations as current evidence.

------------------------------------------------------------------------

## 17. Security, permissions and governance

PowerAI handles source code, credentials, operational data and
potentially privileged engineering actions. Security is therefore part
of the core architecture.

The implementation reports describe: - Authentication and
organization/project authorization. - Encrypted integration
credentials. - Masked secrets in API responses. - Sensitive-data
redaction. - Provider webhook signature checks where supported. -
Timestamp and replay protections where applicable. - Event
deduplication. - Project and tenant isolation. - MCP tool allowlists. -
JSON Schema validation for tool inputs. - Confirmation requirements for
protected MCP tools. - Audit records for sensitive actions. - Isolated
Docker execution for coding tasks. - Approval-gated publishing.

Provider output must be treated as external data, not as trusted
instructions. A message, issue description or repository file must not
be allowed to override system security rules or approval requirements.

------------------------------------------------------------------------

## 18. Operational environment and local development

The reported local PowerAI environment uses Docker-based services and
separate application workspaces.

The project root is:

``` text
d:\SideProjects-NonandaV\Power-Ai
```

The local service ports reported in project context include:

  Service                   Local address / port
  ------------------------- -------------------------
  Next.js web application   `http://localhost:3000`
  Node.js API               `http://localhost:4000`
  Python AI Engine          `http://localhost:8001`
  Temporal server           `localhost:7233`
  Temporal worker health    `http://localhost:8090`
  Temporal UI               `http://localhost:8080`

The actual running services and ports should be confirmed from the
current Docker Compose configuration and environment. These values are
project-context references, not a guarantee that every service is
running at all times.

------------------------------------------------------------------------

## 19. Important terminology

  -----------------------------------------------------------------------
  Term                                Meaning in PowerAI
  ----------------------------------- -----------------------------------
  Project                             A software application connected to
                                      PowerAI

  Repository                          The source-code repository for the
                                      project

  Data source                         A system that supplies project or
                                      operational evidence

  Integration                         A configured connection to an
                                      external provider

  Project binding                     The association between a provider
                                      connection and a PowerAI project

  Evidence                            A source-backed record used to
                                      support analysis

  Suggestion                          An identified improvement
                                      opportunity

  Solution proposal                   A proposed approach for addressing
                                      a suggestion

  Improvement goal                    A measurable objective the project
                                      wants to achieve

  Improvement loop                    A managed improvement lifecycle

  Loop execution                      One execution or cycle within a
                                      loop

  Sandbox                             An isolated environment for code
                                      changes and tests

  Approval                            An explicit authorization for a
                                      protected action

  Baseline                            A reference measurement used for
                                      comparison

  Regression                          A measured deterioration relative
                                      to a valid comparison

  Reflection                          A report evaluating implementation,
                                      technical, deployment and product
                                      outcomes

  Fixture                             Deterministic local test data, not
                                      live provider data

  MCP                                 Model Context Protocol, used to
                                      discover and interact with external
                                      tools
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 20. How to evaluate a PowerAI implementation report

When a development phase is reported as complete, do not rely only on
the word "completed."

For each capability, ask:

1.  Was the existing code audited before changes?
2.  Were existing models and services reused?
3.  Were database migrations applied and validated?
4.  Are APIs scoped to the correct organization and project?
5.  Are tests exercising real application code or only mocks?
6.  Was the local infrastructure exercised?
7.  Were fixture results clearly distinguished from live provider
    results?
8.  Were failure cases tested?
9.  Were previous phases regression-tested?
10. Were documentation and known limitations updated?

Use precise status labels:

-   **IMPLEMENTED:** The code or architecture exists.
-   **AUTOMATED_TESTED:** Automated tests cover the capability.
-   **LOCAL_FIXTURE_VERIFIED:** The flow was exercised locally using
    fixtures or simulated external data.
-   **LIVE_EXTERNAL_VERIFIED:** An actual external provider was
    successfully tested.
-   **NOT_CONFIGURED:** Required credentials or external configuration
    are absent.
-   **NOT_IMPLEMENTED:** The capability does not yet exist.

A feature may have more than one applicable status. For example, an
adapter can be implemented and fixture-verified while its live provider
account remains not configured.

------------------------------------------------------------------------

## 21. The overall vision

PowerAI is being developed as a connected engineering improvement
platform rather than a collection of isolated AI utilities.

Its core journey is:

-   Understand the application from its repository and available
    context.
-   Discover which external sources the project actually uses.
-   Evaluate the evidence available and identify missing context.
-   Detect engineering and product opportunities.
-   Explain why an opportunity matters.
-   Explore possible solutions.
-   Implement selected changes in an isolated environment.
-   Validate changes with tests.
-   Keep humans in control of privileged actions.
-   Track real deployment status.
-   Measure outcomes using valid observations.
-   Reflect on results and continue improving.

The most important architectural idea is that **PowerAI's conclusions
must be limited by the evidence it actually has**.

A GitHub-only project should still receive useful source-code
intelligence. A project with monitoring and analytics can receive
broader operational analysis. A project with stale or disconnected
providers should see those limitations clearly. No mode should fabricate
measurements or claim an improvement that has not been demonstrated.

The long-term ambition is for PowerAI to become a persistent,
evidence-aware, human-supervised AI engineering system that helps teams
understand, improve and maintain software applications over time.

------------------------------------------------------------------------

## 22. Project documentation and source of truth

This guide is an explanatory overview. It does not replace
implementation documentation.

For exact implementation details, consult the current repository
versions of:

-   `GAP_ANALYSIS.md`
-   `IMPLEMENTATION_STATUS.md`
-   `ARCHITECTURE.md`
-   `API_DESIGN.md`
-   `DATABASE_SCHEMA.md`
-   `README.md`
-   `PHASE_H_AUDIT.md`
-   `PHASE_H_IMPLEMENTATION_REPORT.md`
-   `PHASE_I_AUDIT.md` and `PHASE_I_IMPLEMENTATION_REPORT.md`, when
    produced
-   Later phase reports as they become available

When this guide and the current code or latest implementation report
disagree, the code and latest verified implementation report are the
more authoritative source for current implementation status.

**Document purpose:** A self-explanatory introduction to PowerAI's
product vision, architecture, technology stack, features, workflows,
phase history and implementation boundaries.
