-- Phase H: Extend integrations table & add bindings, sync runs, webhooks, events, and MCP tables

ALTER TABLE "integrations" ADD COLUMN "auth_method" TEXT NOT NULL DEFAULT 'API_TOKEN',
ADD COLUMN "credential_type" TEXT NOT NULL DEFAULT 'TOKEN',
ADD COLUMN "health_details" JSONB,
ADD COLUMN "health_status" TEXT NOT NULL DEFAULT 'NOT_CONFIGURED',
ADD COLUMN "last_checked_at" TIMESTAMP(3),
ADD COLUMN "last_error_code" TEXT,
ADD COLUMN "last_error_message" TEXT,
ADD COLUMN "last_synced_at" TIMESTAMP(3),
ADD COLUMN "metadata" JSONB,
ADD COLUMN "scopes" JSONB NOT NULL DEFAULT '[]',
ALTER COLUMN "status" SET DEFAULT 'CONFIGURED';

CREATE TABLE "integration_project_bindings" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT NOT NULL,
    "integration_id" TEXT NOT NULL,
    "external_project_id" TEXT,
    "environment" TEXT NOT NULL DEFAULT 'production',
    "sync_config" JSONB NOT NULL DEFAULT '{}',
    "cursor_state" JSONB NOT NULL DEFAULT '{}',
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_synced_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_project_bindings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "integration_sync_runs" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT,
    "integration_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "mode" TEXT NOT NULL DEFAULT 'INCREMENTAL',
    "status" TEXT NOT NULL DEFAULT 'RUNNING',
    "cursor_before" JSONB,
    "cursor_after" JSONB,
    "records_fetched" INTEGER NOT NULL DEFAULT 0,
    "records_normalized" INTEGER NOT NULL DEFAULT 0,
    "records_deduplicated" INTEGER NOT NULL DEFAULT 0,
    "attempt_count" INTEGER NOT NULL DEFAULT 1,
    "next_retry_at" TIMESTAMP(3),
    "rate_limit_reset_at" TIMESTAMP(3),
    "error_code" TEXT,
    "error_message" TEXT,
    "metadata" JSONB,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),

    CONSTRAINT "integration_sync_runs_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "integration_webhooks" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT,
    "integration_id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "endpoint_url" TEXT NOT NULL,
    "external_webhook_id" TEXT,
    "subscribed_events" JSONB NOT NULL DEFAULT '[]',
    "secret_hint" TEXT,
    "encrypted_secret" TEXT,
    "secret_iv" TEXT,
    "secret_tag" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "last_delivery_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "integration_webhooks_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "integration_events" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT,
    "integration_id" TEXT,
    "webhook_id" TEXT,
    "provider" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "external_event_id" TEXT,
    "dedupe_key" TEXT NOT NULL,
    "environment" TEXT NOT NULL DEFAULT 'production',
    "resource_type" TEXT,
    "resource_id" TEXT,
    "severity" TEXT,
    "status" TEXT NOT NULL DEFAULT 'RECEIVED',
    "signature_valid" BOOLEAN,
    "retry_count" INTEGER NOT NULL DEFAULT 0,
    "next_retry_at" TIMESTAMP(3),
    "error_code" TEXT,
    "error_message" TEXT,
    "normalized_data" JSONB NOT NULL DEFAULT '{}',
    "redacted_payload" JSONB,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "processed_at" TIMESTAMP(3),

    CONSTRAINT "integration_events_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "mcp_servers" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT,
    "integration_id" TEXT,
    "name" TEXT NOT NULL,
    "transport" TEXT NOT NULL DEFAULT 'HTTP',
    "endpoint_url" TEXT,
    "status" TEXT NOT NULL DEFAULT 'CONFIGURED',
    "auth_metadata" JSONB NOT NULL DEFAULT '{}',
    "allowlist_enabled" BOOLEAN NOT NULL DEFAULT true,
    "last_discovered_at" TIMESTAMP(3),
    "last_health_check_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mcp_servers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "mcp_tools" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "server_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "display_name" TEXT,
    "description" TEXT,
    "input_schema" JSONB NOT NULL DEFAULT '{}',
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "is_allowed" BOOLEAN NOT NULL DEFAULT true,
    "requires_confirmation" BOOLEAN NOT NULL DEFAULT true,
    "permission_scope" TEXT NOT NULL DEFAULT 'READ',
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mcp_tools_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "mcp_tool_executions" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "project_id" TEXT,
    "server_id" TEXT NOT NULL,
    "tool_id" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'COMPLETED',
    "input_payload" JSONB NOT NULL DEFAULT '{}',
    "output_data" JSONB,
    "error_code" TEXT,
    "error_message" TEXT,
    "duration_ms" INTEGER,
    "confirmed" BOOLEAN NOT NULL DEFAULT false,
    "executed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mcp_tool_executions_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "integration_project_bindings_organization_id_project_id_idx" ON "integration_project_bindings"("organization_id", "project_id");
CREATE UNIQUE INDEX "integration_project_bindings_integration_id_project_id_key" ON "integration_project_bindings"("integration_id", "project_id");
CREATE INDEX "integration_sync_runs_organization_id_integration_id_starte_idx" ON "integration_sync_runs"("organization_id", "integration_id", "started_at" DESC);
CREATE INDEX "integration_sync_runs_project_id_status_idx" ON "integration_sync_runs"("project_id", "status");
CREATE INDEX "integration_webhooks_organization_id_integration_id_idx" ON "integration_webhooks"("organization_id", "integration_id");
CREATE INDEX "integration_webhooks_provider_status_idx" ON "integration_webhooks"("provider", "status");
CREATE INDEX "integration_events_organization_id_project_id_received_at_idx" ON "integration_events"("organization_id", "project_id", "received_at" DESC);
CREATE INDEX "integration_events_integration_id_status_idx" ON "integration_events"("integration_id", "status");
CREATE UNIQUE INDEX "integration_events_organization_id_provider_dedupe_key_key" ON "integration_events"("organization_id", "provider", "dedupe_key");
CREATE INDEX "mcp_servers_organization_id_project_id_idx" ON "mcp_servers"("organization_id", "project_id");
CREATE INDEX "mcp_tools_organization_id_is_enabled_is_allowed_idx" ON "mcp_tools"("organization_id", "is_enabled", "is_allowed");
CREATE UNIQUE INDEX "mcp_tools_server_id_name_key" ON "mcp_tools"("server_id", "name");
CREATE INDEX "mcp_tool_executions_organization_id_server_id_executed_at_idx" ON "mcp_tool_executions"("organization_id", "server_id", "executed_at" DESC);
CREATE INDEX "integrations_organization_id_status_idx" ON "integrations"("organization_id", "status");

ALTER TABLE "integration_project_bindings" ADD CONSTRAINT "integration_project_bindings_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "integration_project_bindings" ADD CONSTRAINT "integration_project_bindings_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "integration_sync_runs" ADD CONSTRAINT "integration_sync_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "integration_sync_runs" ADD CONSTRAINT "integration_sync_runs_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_sync_runs" ADD CONSTRAINT "integration_sync_runs_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "integration_webhooks" ADD CONSTRAINT "integration_webhooks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "integration_webhooks" ADD CONSTRAINT "integration_webhooks_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_webhooks" ADD CONSTRAINT "integration_webhooks_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "integration_events" ADD CONSTRAINT "integration_events_webhook_id_fkey" FOREIGN KEY ("webhook_id") REFERENCES "integration_webhooks"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "mcp_servers" ADD CONSTRAINT "mcp_servers_integration_id_fkey" FOREIGN KEY ("integration_id") REFERENCES "integrations"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "mcp_tools" ADD CONSTRAINT "mcp_tools_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "mcp_servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "mcp_tool_executions" ADD CONSTRAINT "mcp_tool_executions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "mcp_tool_executions" ADD CONSTRAINT "mcp_tool_executions_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "projects"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "mcp_tool_executions" ADD CONSTRAINT "mcp_tool_executions_server_id_fkey" FOREIGN KEY ("server_id") REFERENCES "mcp_servers"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "mcp_tool_executions" ADD CONSTRAINT "mcp_tool_executions_tool_id_fkey" FOREIGN KEY ("tool_id") REFERENCES "mcp_tools"("id") ON DELETE CASCADE ON UPDATE CASCADE;
