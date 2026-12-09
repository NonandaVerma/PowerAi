-- Phase F: Real Autonomous Coding Agent & Sandbox Execution tracking
ALTER TABLE "engineering_tasks"
  ADD COLUMN IF NOT EXISTS "solution_proposal_id" TEXT,
  ADD COLUMN IF NOT EXISTS "suggestion_id" TEXT,
  ADD COLUMN IF NOT EXISTS "loop_id" TEXT,
  ADD COLUMN IF NOT EXISTS "loop_execution_id" TEXT,
  ADD COLUMN IF NOT EXISTS "base_commit_sha" TEXT,
  ADD COLUMN IF NOT EXISTS "resulting_commit_sha" TEXT,
  ADD COLUMN IF NOT EXISTS "iteration_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "execution_logs" JSONB,
  ADD COLUMN IF NOT EXISTS "verification_report" JSONB,
  ADD COLUMN IF NOT EXISTS "explanation" TEXT,
  ADD COLUMN IF NOT EXISTS "remaining_risks" JSONB,
  ADD COLUMN IF NOT EXISTS "changed_files_summary" JSONB,
  ADD COLUMN IF NOT EXISTS "published_at" TIMESTAMP(3);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'engineering_tasks_solution_proposal_id_fkey'
  ) THEN
    ALTER TABLE "engineering_tasks"
      ADD CONSTRAINT "engineering_tasks_solution_proposal_id_fkey"
      FOREIGN KEY ("solution_proposal_id") REFERENCES "solution_proposals"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'engineering_tasks_suggestion_id_fkey'
  ) THEN
    ALTER TABLE "engineering_tasks"
      ADD CONSTRAINT "engineering_tasks_suggestion_id_fkey"
      FOREIGN KEY ("suggestion_id") REFERENCES "suggestions"("id")
      ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "engineering_tasks_solution_proposal_id_idx"
  ON "engineering_tasks"("solution_proposal_id");
