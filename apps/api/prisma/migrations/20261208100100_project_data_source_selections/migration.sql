ALTER TABLE "projects"
  ADD COLUMN IF NOT EXISTS "analysis_mode" TEXT NOT NULL DEFAULT 'SOURCE_CODE_ONLY',
  ADD COLUMN IF NOT EXISTS "onboarding_step" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "onboarding_completed_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "skipped_optional_sources" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "project_data_source_selections" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "provider" "IntegrationProvider" NOT NULL,
  "is_selected" BOOLEAN NOT NULL DEFAULT true,
  "is_optional" BOOLEAN NOT NULL DEFAULT true,
  "is_skipped" BOOLEAN NOT NULL DEFAULT false,
  "selection_state" TEXT NOT NULL DEFAULT 'SELECTED',
  "integration_id" TEXT,
  "notes" TEXT,
  "selected_by_id" TEXT,
  "selected_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "project_data_source_selections_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "project_data_source_selections_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "project_data_source_selections_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "project_data_source_selections_project_id_provider_key"
  ON "project_data_source_selections"("project_id", "provider");

CREATE INDEX IF NOT EXISTS "project_data_source_selections_organization_id_project_id_idx"
  ON "project_data_source_selections"("organization_id", "project_id");
