CREATE TABLE IF NOT EXISTS "knowledge_entities" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "entity_key" TEXT NOT NULL,
  "entity_type" "KnowledgeEntityType" NOT NULL,
  "name" TEXT NOT NULL,
  "module_name" TEXT,
  "file_path" TEXT,
  "symbol_name" TEXT,
  "layer" TEXT,
  "content_hash" TEXT,
  "commit_sha" TEXT,
  "source_record_type" TEXT,
  "source_record_id" TEXT,
  "provenance" "KnowledgeProvenance" NOT NULL DEFAULT 'SOURCE_VERIFIED',
  "extraction_method" TEXT NOT NULL DEFAULT 'STATIC_AST',
  "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.9,
  "validity_status" "KnowledgeValidityStatus" NOT NULL DEFAULT 'CURRENT',
  "summary" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "human_notes" TEXT,
  "first_observed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_verified_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "knowledge_entities_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "knowledge_entities_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "knowledge_entities_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_entities_project_id_entity_key_key" ON "knowledge_entities"("project_id", "entity_key");
CREATE INDEX IF NOT EXISTS "knowledge_entities_organization_id_project_id_entity_type_idx" ON "knowledge_entities"("organization_id", "project_id", "entity_type");
CREATE INDEX IF NOT EXISTS "knowledge_entities_project_id_file_path_idx" ON "knowledge_entities"("project_id", "file_path");
CREATE INDEX IF NOT EXISTS "knowledge_entities_project_id_validity_status_idx" ON "knowledge_entities"("project_id", "validity_status");

CREATE TABLE IF NOT EXISTS "knowledge_relationships" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "source_entity_id" TEXT NOT NULL,
  "target_entity_id" TEXT NOT NULL,
  "relation_type" "KnowledgeRelationType" NOT NULL,
  "provenance" "KnowledgeProvenance" NOT NULL DEFAULT 'SOURCE_VERIFIED',
  "extraction_method" TEXT NOT NULL DEFAULT 'STATIC_AST',
  "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.85,
  "validity_status" "KnowledgeValidityStatus" NOT NULL DEFAULT 'CURRENT',
  "evidence_file" TEXT,
  "evidence_line" INTEGER,
  "commit_sha" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "first_observed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_verified_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "knowledge_relationships_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "knowledge_relationships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "knowledge_relationships_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "knowledge_relationships_source_entity_id_fkey" FOREIGN KEY ("source_entity_id") REFERENCES "knowledge_entities"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "knowledge_relationships_target_entity_id_fkey" FOREIGN KEY ("target_entity_id") REFERENCES "knowledge_entities"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "knowledge_relationships_project_id_source_entity_id_target_en_key" ON "knowledge_relationships"("project_id", "source_entity_id", "target_entity_id", "relation_type");
CREATE INDEX IF NOT EXISTS "knowledge_relationships_organization_id_project_id_relation_idx" ON "knowledge_relationships"("organization_id", "project_id", "relation_type");
CREATE INDEX IF NOT EXISTS "knowledge_relationships_project_id_validity_status_idx" ON "knowledge_relationships"("project_id", "validity_status");

CREATE TABLE IF NOT EXISTS "knowledge_index_snapshots" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "repository_id" TEXT,
  "mode" TEXT NOT NULL DEFAULT 'FULL',
  "status" TEXT NOT NULL DEFAULT 'COMPLETED',
  "commit_sha" TEXT,
  "previous_commit_sha" TEXT,
  "analysis_mode" TEXT NOT NULL DEFAULT 'SOURCE_CODE_ONLY',
  "files_discovered" INTEGER NOT NULL DEFAULT 0,
  "files_indexed" INTEGER NOT NULL DEFAULT 0,
  "files_modified" INTEGER NOT NULL DEFAULT 0,
  "files_deleted" INTEGER NOT NULL DEFAULT 0,
  "entities_count" INTEGER NOT NULL DEFAULT 0,
  "relationships_count" INTEGER NOT NULL DEFAULT 0,
  "file_hashes" JSONB NOT NULL DEFAULT '{}',
  "summary" TEXT,
  "limitations" JSONB NOT NULL DEFAULT '[]',
  "error_message" TEXT,
  "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "completed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "knowledge_index_snapshots_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "knowledge_index_snapshots_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "knowledge_index_snapshots_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX IF NOT EXISTS "knowledge_index_snapshots_organization_id_project_id_created_at_idx" ON "knowledge_index_snapshots"("organization_id", "project_id", "created_at" DESC);

CREATE TABLE IF NOT EXISTS "engineering_memories" (
  "id" TEXT NOT NULL,
  "organization_id" TEXT NOT NULL,
  "project_id" TEXT NOT NULL,
  "memory_key" TEXT NOT NULL,
  "category" "MemoryCategory" NOT NULL,
  "memory_type" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "content" JSONB NOT NULL DEFAULT '{}',
  "related_entity_keys" JSONB NOT NULL DEFAULT '[]',
  "related_file_paths" JSONB NOT NULL DEFAULT '[]',
  "module_name" TEXT,
  "provenance" "KnowledgeProvenance" NOT NULL DEFAULT 'SOURCE_VERIFIED',
  "confidence" DOUBLE PRECISION NOT NULL DEFAULT 0.85,
  "verification_status" TEXT NOT NULL DEFAULT 'VERIFIED',
  "validity_status" "KnowledgeValidityStatus" NOT NULL DEFAULT 'CURRENT',
  "commit_sha" TEXT,
  "loop_id" TEXT,
  "suggestion_id" TEXT,
  "solution_id" TEXT,
  "execution_id" TEXT,
  "task_id" TEXT,
  "reflection_id" TEXT,
  "human_corrections" JSONB NOT NULL DEFAULT '[]',
  "superseded_by_id" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "first_observed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_confirmed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "engineering_memories_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "engineering_memories_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "engineering_memories_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "engineering_memories_project_id_memory_key_key" ON "engineering_memories"("project_id", "memory_key");
CREATE INDEX IF NOT EXISTS "engineering_memories_organization_id_project_id_category_idx" ON "engineering_memories"("organization_id", "project_id", "category");
CREATE INDEX IF NOT EXISTS "engineering_memories_project_id_validity_status_idx" ON "engineering_memories"("project_id", "validity_status");
CREATE INDEX IF NOT EXISTS "engineering_memories_project_id_module_name_idx" ON "engineering_memories"("project_id", "module_name");
