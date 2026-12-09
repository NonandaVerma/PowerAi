-- Phase I: Orchestrator goal progress, schedule toggle, budgets, and execution stage checkpoints

ALTER TABLE "improvement_goals"
  ADD COLUMN "metric_name" TEXT,
  ADD COLUMN "direction" TEXT,
  ADD COLUMN "current_value" DOUBLE PRECISION,
  ADD COLUMN "progress_percent" DOUBLE PRECISION,
  ADD COLUMN "last_evaluated_at" TIMESTAMP(3);

ALTER TABLE "improvement_loops"
  ADD COLUMN "schedule_enabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "next_scheduled_at" TIMESTAMP(3),
  ADD COLUMN "archived_at" TIMESTAMP(3),
  ADD COLUMN "budget_config" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "budget_usage" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "health_status" TEXT NOT NULL DEFAULT 'HEALTHY';

ALTER TABLE "loop_executions"
  ADD COLUMN "current_stage" TEXT,
  ADD COLUMN "stage_checkpoints" JSONB NOT NULL DEFAULT '{}',
  ADD COLUMN "coalesced_event_ids" JSONB NOT NULL DEFAULT '[]',
  ADD COLUMN "trigger_payload" JSONB,
  ADD COLUMN "cancelled_at" TIMESTAMP(3);
