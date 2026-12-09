-- Phase G: Production Metrics & Reflection Engine

ALTER TYPE "LoopStatus" ADD VALUE IF NOT EXISTS 'DEPLOYMENT_PENDING';
ALTER TYPE "LoopStatus" ADD VALUE IF NOT EXISTS 'DEPLOYMENT_TRACKING';
ALTER TYPE "LoopStatus" ADD VALUE IF NOT EXISTS 'REFLECTION_PENDING';
ALTER TYPE "LoopStatus" ADD VALUE IF NOT EXISTS 'REFLECTION_COMPLETED';

CREATE TYPE "MetricCategory" AS ENUM (
  'PERFORMANCE',
  'RELIABILITY',
  'PRODUCT_UX',
  'ENGINEERING_QUALITY',
  'INFRASTRUCTURE'
);

CREATE TYPE "MetricDirection" AS ENUM (
  'LOWER_IS_BETTER',
  'HIGHER_IS_BETTER',
  'TARGET_RANGE',
  'INFORMATIONAL'
);

CREATE TYPE "BaselineStatus" AS ENUM (
  'CAPTURED',
  'INSUFFICIENT_DATA',
  'BASELINE_UNAVAILABLE'
);

CREATE TYPE "MetricComparisonStatus" AS ENUM (
  'IMPROVED',
  'REGRESSED',
  'UNCHANGED',
  'MIXED',
  'INCONCLUSIVE',
  'INSUFFICIENT_DATA',
  'BASELINE_UNAVAILABLE',
  'POST_DEPLOYMENT_DATA_PENDING'
);

CREATE TYPE "ImplementationOutcome" AS ENUM (
  'SUCCESSFUL',
  'PARTIALLY_SUCCESSFUL',
  'FAILED',
  'NOT_VERIFIED'
);

CREATE TYPE "TechnicalOutcome" AS ENUM (
  'PASSED',
  'PARTIALLY_PASSED',
  'FAILED',
  'INCONCLUSIVE'
);

CREATE TYPE "DeploymentOutcome" AS ENUM (
  'DEPLOYED',
  'NOT_DEPLOYED',
  'DEPLOYMENT_FAILED',
  'ROLLED_BACK',
  'UNKNOWN'
);

CREATE TYPE "ProductOutcome" AS ENUM (
  'IMPROVED',
  'PARTIALLY_IMPROVED',
  'NO_MEASURABLE_IMPROVEMENT',
  'REGRESSED',
  'MIXED',
  'INCONCLUSIVE',
  'PENDING_DATA',
  'NOT_APPLICABLE'
);

CREATE TYPE "OverallReflectionOutcome" AS ENUM (
  'SUCCESSFUL_IMPROVEMENT',
  'TECHNICALLY_SUCCESSFUL_PRODUCT_IMPACT_UNVERIFIED',
  'PARTIAL_SUCCESS',
  'NO_MEASURABLE_IMPROVEMENT',
  'REGRESSION_DETECTED',
  'FAILED_IMPLEMENTATION',
  'AWAITING_DEPLOYMENT',
  'AWAITING_METRICS',
  'INSUFFICIENT_EVIDENCE'
);

CREATE TYPE "ReflectionStatus" AS ENUM (
  'PENDING',
  'COMPLETED',
  'FAILED',
  'AWAITING_DEPLOYMENT',
  'AWAITING_METRICS'
);

CREATE TYPE "ReflectionFindingType" AS ENUM (
  'IMPROVEMENT_EVIDENCE',
  'REGRESSION',
  'RISK',
  'FOLLOW_UP'
);

ALTER TABLE "improvement_goals"
  ADD COLUMN IF NOT EXISTS "achieved_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "achieved_summary" TEXT;

CREATE TABLE IF NOT EXISTS "metric_definitions" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "description" TEXT,
  "category" "MetricCategory" NOT NULL DEFAULT 'PERFORMANCE',
  "unit" TEXT NOT NULL DEFAULT 'ms',
  "data_type" TEXT NOT NULL DEFAULT 'FLOAT',
  "aggregation_type" TEXT NOT NULL DEFAULT 'AVG',
  "direction" "MetricDirection" NOT NULL DEFAULT 'LOWER_IS_BETTER',
  "threshold_config" JSONB,
  "metadata" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "metric_definitions_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "metric_definitions_project_id_name_key" ON "metric_definitions"("project_id", "name");
CREATE INDEX IF NOT EXISTS "metric_definitions_organization_id_project_id_category_idx" ON "metric_definitions"("organization_id", "project_id", "category");

ALTER TABLE "metric_definitions"
  ADD CONSTRAINT "metric_definitions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "metric_observations" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "metric_definition_id" TEXT NOT NULL,
  "value" DOUBLE PRECISION NOT NULL,
  "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "source" TEXT NOT NULL DEFAULT 'INTERNAL',
  "environment" TEXT NOT NULL DEFAULT 'production',
  "tags" JSONB,
  "dimensions" JSONB,
  "dedupe_key" TEXT,
  "metadata" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "metric_observations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "metric_observations_project_id_dedupe_key_key" ON "metric_observations"("project_id", "dedupe_key");
CREATE INDEX IF NOT EXISTS "metric_observations_project_id_metric_definition_id_environ_idx" ON "metric_observations"("project_id", "metric_definition_id", "environment", "timestamp" DESC);

ALTER TABLE "metric_observations"
  ADD CONSTRAINT "metric_observations_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "metric_observations_metric_definition_id_fkey" FOREIGN KEY ("metric_definition_id") REFERENCES "metric_definitions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "metric_collections" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "environment" TEXT NOT NULL DEFAULT 'production',
  "status" TEXT NOT NULL DEFAULT 'COMPLETED',
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  "records_collected" INTEGER NOT NULL DEFAULT 0,
  "error_message" TEXT,
  "metadata" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "metric_collections_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "metric_collections_organization_id_project_id_created_at_idx" ON "metric_collections"("organization_id", "project_id", "created_at" DESC);

ALTER TABLE "metric_collections"
  ADD CONSTRAINT "metric_collections_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "metric_baselines"
  ADD COLUMN IF NOT EXISTS "goal_id" TEXT,
  ADD COLUMN IF NOT EXISTS "execution_id" TEXT,
  ADD COLUMN IF NOT EXISTS "metric_definition_id" TEXT,
  ADD COLUMN IF NOT EXISTS "aggregation_type" TEXT NOT NULL DEFAULT 'AVG',
  ADD COLUMN IF NOT EXISTS "percentile" INTEGER,
  ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'INTERNAL',
  ADD COLUMN IF NOT EXISTS "environment" TEXT NOT NULL DEFAULT 'production',
  ADD COLUMN IF NOT EXISTS "status" "BaselineStatus" NOT NULL DEFAULT 'CAPTURED',
  ADD COLUMN IF NOT EXISTS "metadata" JSONB,
  ALTER COLUMN "baseline_value" DROP NOT NULL,
  ALTER COLUMN "sample_size" SET DEFAULT 0;

CREATE INDEX IF NOT EXISTS "metric_baselines_execution_id_metric_name_idx" ON "metric_baselines"("execution_id", "metric_name");

ALTER TABLE "metric_baselines"
  ADD CONSTRAINT "metric_baselines_goal_id_fkey" FOREIGN KEY ("goal_id") REFERENCES "improvement_goals"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "metric_baselines_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "loop_executions"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "metric_baselines_metric_definition_id_fkey" FOREIGN KEY ("metric_definition_id") REFERENCES "metric_definitions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "metric_comparisons" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "metric_definition_id" TEXT NOT NULL,
  "baseline_id" TEXT,
  "improvement_loop_id" TEXT,
  "loop_execution_id" TEXT,
  "before_value" DOUBLE PRECISION,
  "after_value" DOUBLE PRECISION,
  "before_sample_size" INTEGER NOT NULL DEFAULT 0,
  "after_sample_size" INTEGER NOT NULL DEFAULT 0,
  "absolute_change" DOUBLE PRECISION,
  "percentage_change" DOUBLE PRECISION,
  "percentage_point_change" DOUBLE PRECISION,
  "direction" "MetricDirection" NOT NULL,
  "comparison_status" "MetricComparisonStatus" NOT NULL,
  "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  "statistical_notes" JSONB,
  "measurement_window" TEXT,
  "environment" TEXT NOT NULL DEFAULT 'production',
  "evidence_refs" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "metric_comparisons_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "metric_comparisons_organization_id_project_id_created_at_idx" ON "metric_comparisons"("organization_id", "project_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "metric_comparisons_loop_execution_id_idx" ON "metric_comparisons"("loop_execution_id");

ALTER TABLE "metric_comparisons"
  ADD CONSTRAINT "metric_comparisons_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "metric_comparisons_metric_definition_id_fkey" FOREIGN KEY ("metric_definition_id") REFERENCES "metric_definitions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "metric_comparisons_baseline_id_fkey" FOREIGN KEY ("baseline_id") REFERENCES "metric_baselines"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "metric_comparisons_improvement_loop_id_fkey" FOREIGN KEY ("improvement_loop_id") REFERENCES "improvement_loops"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "metric_comparisons_loop_execution_id_fkey" FOREIGN KEY ("loop_execution_id") REFERENCES "loop_executions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "reflection_reports" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "improvement_goal_id" TEXT,
  "improvement_loop_id" TEXT,
  "loop_execution_id" TEXT,
  "engineering_task_id" TEXT,
  "solution_proposal_id" TEXT,
  "status" "ReflectionStatus" NOT NULL DEFAULT 'COMPLETED',
  "generation_mode" TEXT NOT NULL DEFAULT 'DETERMINISTIC',
  "implementation_outcome" "ImplementationOutcome" NOT NULL,
  "technical_outcome" "TechnicalOutcome" NOT NULL,
  "deployment_outcome" "DeploymentOutcome" NOT NULL,
  "product_outcome" "ProductOutcome" NOT NULL,
  "overall_outcome" "OverallReflectionOutcome" NOT NULL,
  "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  "summary" TEXT NOT NULL,
  "evidence" JSONB NOT NULL,
  "metric_comparison_ids" JSONB NOT NULL DEFAULT '[]',
  "identified_regressions" JSONB NOT NULL DEFAULT '[]',
  "remaining_risks" JSONB NOT NULL DEFAULT '[]',
  "recommendations" JSONB NOT NULL DEFAULT '[]',
  "limitations" JSONB NOT NULL DEFAULT '[]',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "reflection_reports_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "reflection_reports_organization_id_project_id_created_at_idx" ON "reflection_reports"("organization_id", "project_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "reflection_reports_improvement_loop_id_created_at_idx" ON "reflection_reports"("improvement_loop_id", "created_at" DESC);
CREATE INDEX IF NOT EXISTS "reflection_reports_loop_execution_id_idx" ON "reflection_reports"("loop_execution_id");

ALTER TABLE "reflection_reports"
  ADD CONSTRAINT "reflection_reports_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "reflection_reports_improvement_goal_id_fkey" FOREIGN KEY ("improvement_goal_id") REFERENCES "improvement_goals"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "reflection_reports_improvement_loop_id_fkey" FOREIGN KEY ("improvement_loop_id") REFERENCES "improvement_loops"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "reflection_reports_loop_execution_id_fkey" FOREIGN KEY ("loop_execution_id") REFERENCES "loop_executions"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "reflection_reports_engineering_task_id_fkey" FOREIGN KEY ("engineering_task_id") REFERENCES "engineering_tasks"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  ADD CONSTRAINT "reflection_reports_solution_proposal_id_fkey" FOREIGN KEY ("solution_proposal_id") REFERENCES "solution_proposals"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "reflection_findings" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "reflection_report_id" TEXT NOT NULL,
  "finding_type" "ReflectionFindingType" NOT NULL,
  "severity" "Severity" NOT NULL DEFAULT 'MEDIUM',
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "metric_name" TEXT,
  "before_value" DOUBLE PRECISION,
  "after_value" DOUBLE PRECISION,
  "observed_change" TEXT,
  "expected_threshold" TEXT,
  "evidence_source" TEXT,
  "evidence_refs" JSONB,
  "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.0,
  "recommendation" TEXT,
  "metadata" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "reflection_findings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "reflection_findings_project_id_finding_type_severity_idx" ON "reflection_findings"("project_id", "finding_type", "severity");

ALTER TABLE "reflection_findings"
  ADD CONSTRAINT "reflection_findings_reflection_report_id_fkey" FOREIGN KEY ("reflection_report_id") REFERENCES "reflection_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
