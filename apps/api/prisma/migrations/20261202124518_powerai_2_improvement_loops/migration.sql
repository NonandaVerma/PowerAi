-- CreateEnum
CREATE TYPE "LoopStatus" AS ENUM ('DRAFT', 'ACTIVE', 'MONITORING', 'ISSUE_DETECTED', 'INVESTIGATING', 'SOLUTION_PENDING', 'BUILDING', 'TESTING', 'AWAITING_APPROVAL', 'PR_OPEN', 'REFLECTING', 'SUCCESSFUL', 'PAUSED', 'FAILED');

-- CreateEnum
CREATE TYPE "GoalCategory" AS ENUM ('LATENCY', 'ERROR_RATE', 'SECURITY', 'TEST_COVERAGE', 'CONVERSION', 'ACCESSIBILITY', 'RELIABILITY', 'CODE_QUALITY');

-- CreateEnum
CREATE TYPE "SuggestionStatus" AS ENUM ('OPEN', 'ACCEPTED', 'DISMISSED', 'IMPLEMENTED');

-- CreateEnum
CREATE TYPE "SolutionComplexity" AS ENUM ('LOW', 'MEDIUM', 'HIGH');

-- CreateEnum
CREATE TYPE "SolutionStatus" AS ENUM ('PROPOSED', 'SELECTED', 'REJECTED', 'IMPLEMENTED');

-- CreateTable
CREATE TABLE "improvement_goals" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category" "GoalCategory" NOT NULL DEFAULT 'LATENCY',
    "objective" TEXT NOT NULL,
    "success_metrics" JSONB NOT NULL,
    "baseline_values" JSONB NOT NULL,
    "target_values" JSONB NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "improvement_goals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "improvement_loops" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "goal_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "status" "LoopStatus" NOT NULL DEFAULT 'DRAFT',
    "monitoring_config" JSONB NOT NULL,
    "trigger_config" JSONB NOT NULL,
    "schedule_cron" TEXT NOT NULL DEFAULT '*/15 * * * *',
    "responsible_agents" JSONB NOT NULL,
    "execution_policy" JSONB NOT NULL,
    "approval_policy" JSONB NOT NULL,
    "temporal_workflow_id" TEXT,
    "last_checked_at" TIMESTAMP(3),
    "last_triggered_at" TIMESTAMP(3),
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "improvement_loops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loop_executions" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "loop_id" TEXT NOT NULL,
    "trigger_source" TEXT NOT NULL,
    "status" "LoopStatus" NOT NULL DEFAULT 'ISSUE_DETECTED',
    "baseline_snapshot" JSONB,
    "observed_metrics" JSONB,
    "selected_solution_id" TEXT,
    "task_id" TEXT,
    "pull_request_id" TEXT,
    "improvement_cycle_id" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "error_message" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loop_executions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "loop_events" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "loop_id" TEXT NOT NULL,
    "execution_id" TEXT,
    "event_type" TEXT NOT NULL,
    "from_status" "LoopStatus",
    "to_status" "LoopStatus",
    "actor_type" TEXT NOT NULL DEFAULT 'SYSTEM',
    "actor_id" TEXT,
    "summary" TEXT NOT NULL,
    "payload" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "loop_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "suggestions" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "loop_id" TEXT,
    "execution_id" TEXT,
    "source_type" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "problem_statement" TEXT NOT NULL,
    "supporting_evidence" JSONB NOT NULL,
    "affected_components" JSONB NOT NULL,
    "severity" "Severity" NOT NULL,
    "confidence" DOUBLE PRECISION NOT NULL,
    "expected_impact" TEXT NOT NULL,
    "relevant_metric" TEXT NOT NULL,
    "priority_score" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "recommended_action" TEXT NOT NULL,
    "status" "SuggestionStatus" NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "suggestions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "solution_proposals" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "suggestion_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "proposed_implementation" TEXT NOT NULL,
    "expected_outcome" TEXT NOT NULL,
    "technical_approach" TEXT NOT NULL,
    "affected_files" JSONB NOT NULL,
    "implementation_scope" TEXT NOT NULL,
    "complexity" "SolutionComplexity" NOT NULL DEFAULT 'MEDIUM',
    "risks" JSONB NOT NULL,
    "dependencies" JSONB NOT NULL,
    "testing_strategy" TEXT NOT NULL,
    "expected_metric_delta" JSONB NOT NULL,
    "status" "SolutionStatus" NOT NULL DEFAULT 'PROPOSED',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "solution_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "metric_baselines" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "loop_id" TEXT,
    "metric_name" TEXT NOT NULL,
    "endpoint_or_service" TEXT NOT NULL,
    "baseline_value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL DEFAULT 'ms',
    "sample_size" INTEGER NOT NULL DEFAULT 1,
    "window_start" TIMESTAMP(3) NOT NULL,
    "window_end" TIMESTAMP(3) NOT NULL,
    "captured_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "metric_baselines_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "improvement_goals_organization_id_project_id_is_active_idx" ON "improvement_goals"("organization_id", "project_id", "is_active");

-- CreateIndex
CREATE INDEX "improvement_loops_organization_id_project_id_status_idx" ON "improvement_loops"("organization_id", "project_id", "status");

-- CreateIndex
CREATE INDEX "loop_executions_loop_id_created_at_idx" ON "loop_executions"("loop_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "loop_events_loop_id_created_at_idx" ON "loop_events"("loop_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "suggestions_organization_id_project_id_status_priority_scor_idx" ON "suggestions"("organization_id", "project_id", "status", "priority_score" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "suggestions_project_id_dedupe_key_key" ON "suggestions"("project_id", "dedupe_key");

-- CreateIndex
CREATE INDEX "solution_proposals_suggestion_id_status_idx" ON "solution_proposals"("suggestion_id", "status");

-- CreateIndex
CREATE INDEX "metric_baselines_project_id_metric_name_captured_at_idx" ON "metric_baselines"("project_id", "metric_name", "captured_at" DESC);

-- AddForeignKey
ALTER TABLE "improvement_goals" ADD CONSTRAINT "improvement_goals_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "improvement_loops" ADD CONSTRAINT "improvement_loops_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "improvement_loops" ADD CONSTRAINT "improvement_loops_goal_id_fkey" FOREIGN KEY ("goal_id") REFERENCES "improvement_goals"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loop_executions" ADD CONSTRAINT "loop_executions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loop_executions" ADD CONSTRAINT "loop_executions_loop_id_fkey" FOREIGN KEY ("loop_id") REFERENCES "improvement_loops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loop_events" ADD CONSTRAINT "loop_events_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loop_events" ADD CONSTRAINT "loop_events_loop_id_fkey" FOREIGN KEY ("loop_id") REFERENCES "improvement_loops"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "loop_events" ADD CONSTRAINT "loop_events_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "loop_executions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_loop_id_fkey" FOREIGN KEY ("loop_id") REFERENCES "improvement_loops"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "suggestions" ADD CONSTRAINT "suggestions_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "loop_executions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "solution_proposals" ADD CONSTRAINT "solution_proposals_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "solution_proposals" ADD CONSTRAINT "solution_proposals_suggestion_id_fkey" FOREIGN KEY ("suggestion_id") REFERENCES "suggestions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "metric_baselines" ADD CONSTRAINT "metric_baselines_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "metric_baselines" ADD CONSTRAINT "metric_baselines_loop_id_fkey" FOREIGN KEY ("loop_id") REFERENCES "improvement_loops"("id") ON DELETE SET NULL ON UPDATE CASCADE;
