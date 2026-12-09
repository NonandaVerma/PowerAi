'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Cpu, Play, Plus, Search, ShieldAlert, Trash2 } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatusBadge } from '@/components/ui/Primitives';

export default function McpManagementPage() {
  const { activeOrgId, activeProjectId } = useAuth();
  const [servers, setServers] = useState([]);
  const [name, setName] = useState('Local Fixture MCP Server');
  const [transport, setTransport] = useState('FIXTURE');
  const [endpointUrl, setEndpointUrl] = useState('');
  const [invokeInputs, setInvokeInputs] = useState({});
  const [confirmChecks, setConfirmChecks] = useState({});
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function load() {
    const list = await api.getMcpServers().catch(() => []);
    setServers(list || []);
  }

  useEffect(() => {
    if (activeOrgId) load();
  }, [activeOrgId]);

  async function handleRegister(e) {
    e.preventDefault();
    setError('');
    setMessage('');
    try {
      await api.createMcpServer({
        name,
        transport,
        endpointUrl: endpointUrl || null,
        projectId: activeProjectId || null,
        allowlistEnabled: true,
      });
      await load();
      setMessage(`Registered MCP server "${name}". Run Discover Tools next.`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleDiscover(serverId) {
    setError('');
    setMessage('');
    try {
      const res = await api.discoverMcpTools(serverId);
      await load();
      setMessage(`Discovered ${(res.tools || []).length} MCP tools.`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleToggleTool(tool) {
    setError('');
    try {
      if (tool.isEnabled) await api.disableMcpTool(tool.id);
      else await api.enableMcpTool(tool.id);
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleInvoke(tool) {
    setError('');
    setMessage('');
    try {
      const raw = invokeInputs[tool.id] || '{"service":"checkout-api"}';
      const parsed = JSON.parse(raw);
      const exec = await api.invokeMcpTool(tool.id, {
        projectId: activeProjectId || undefined,
        input: parsed,
        confirmed: Boolean(confirmChecks[tool.id]),
      });
      await load();
      setMessage(`Tool "${tool.name}" executed (${exec.status}): ${JSON.stringify(exec.outputData)}`);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/integrations" className="mb-1 inline-flex items-center gap-1 text-xs text-blue-400">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Integrations
          </Link>
          <h1 className="text-lg font-semibold text-slate-100">MCP Server & Tool Governance</h1>
          <p className="text-xs text-slate-400">
            Schema-validated, allowlist-gated Model Context Protocol integration. External tool outputs are treated as untrusted data.
          </p>
        </div>
      </div>

      <div className="flex items-start gap-2 rounded border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <span>
          Security policy: Tools require explicit enablement + allowlist approval, schema validation, confirmation for consequential actions, and full execution audit logging.
        </span>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      <Card title="Register MCP Server">
        <form onSubmit={handleRegister} className="grid grid-cols-1 gap-3 md:grid-cols-4">
          <input
            type="text"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Server Name"
            className="rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
          />
          <select
            value={transport}
            onChange={(e) => setTransport(e.target.value)}
            className="rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
          >
            <option value="FIXTURE">FIXTURE (Local Demo)</option>
            <option value="HTTP">HTTP JSON-RPC</option>
            <option value="SSE">SSE</option>
          </select>
          <input
            type="text"
            value={endpointUrl}
            onChange={(e) => setEndpointUrl(e.target.value)}
            placeholder="http://localhost:9000/mcp (optional for FIXTURE)"
            className="rounded border border-border bg-panel px-3 py-2 font-mono text-xs text-slate-100"
          />
          <button
            type="submit"
            className="inline-flex items-center justify-center gap-1.5 rounded bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500"
          >
            <Plus className="h-3.5 w-3.5" /> Register Server
          </button>
        </form>
      </Card>

      {!servers.length ? (
        <EmptyState
          icon={Cpu}
          title="No MCP servers registered"
          description="Register a local FIXTURE or remote HTTP MCP server above to discover schemas and govern tool invocations."
        />
      ) : (
        <div className="space-y-4">
          {servers.map((srv) => (
            <Card
              key={srv.id}
              title={srv.name}
              subtitle={`Transport: ${srv.transport} · Endpoint: ${srv.endpointUrl || 'Local Fixture'} · Allowlist: ${srv.allowlistEnabled ? 'Enforced' : 'Open'}`}
              action={
                <div className="flex items-center gap-2">
                  <StatusBadge status={srv.status} />
                  <button
                    onClick={() => handleDiscover(srv.id)}
                    className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-xs text-blue-300"
                  >
                    <Search className="h-3.5 w-3.5" /> Discover Tools
                  </button>
                  <button
                    onClick={async () => {
                      if (window.confirm(`Delete MCP server "${srv.name}"?`)) {
                        await api.deleteMcpServer(srv.id);
                        await load();
                      }
                    }}
                    className="rounded border border-border bg-panel p-1.5 text-rose-400"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              }
            >
              {!(srv.tools || []).length ? (
                <p className="text-xs text-slate-500">Click Discover Tools to inspect schemas exposed by this server.</p>
              ) : (
                <div className="space-y-3">
                  {srv.tools.map((tool) => (
                    <div key={tool.id} className="rounded border border-border bg-panel p-3 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-mono font-semibold text-slate-100">{tool.name}</span>
                          <span className="ml-2 rounded border border-slate-700 bg-surface px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                            {tool.permissionScope}
                          </span>
                          {tool.requiresConfirmation && (
                            <span className="ml-1.5 rounded border border-amber-500/30 bg-amber-500/10 px-1.5 py-0.5 font-mono text-[10px] text-amber-300">
                              CONFIRM_REQUIRED
                            </span>
                          )}
                          <p className="mt-1 text-slate-400">{tool.description}</p>
                        </div>
                        <button
                          onClick={() => handleToggleTool(tool)}
                          className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                            tool.isEnabled
                              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                              : 'border-rose-500/40 bg-rose-500/15 text-rose-300'
                          }`}
                        >
                          {tool.isEnabled ? 'Enabled' : 'Disabled'}
                        </button>
                      </div>

                      <div className="mt-2.5 grid grid-cols-1 gap-2 lg:grid-cols-2">
                        <pre className="rounded border border-border bg-canvas p-2 font-mono text-[10px] text-slate-400">
                          Schema: {JSON.stringify(tool.inputSchema || {}, null, 2)}
                        </pre>
                        <div className="space-y-2">
                          <input
                            type="text"
                            value={invokeInputs[tool.id] ?? '{"service":"checkout-api"}'}
                            onChange={(e) => setInvokeInputs((prev) => ({ ...prev, [tool.id]: e.target.value }))}
                            className="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-[11px] text-slate-100"
                          />
                          <div className="flex items-center justify-between">
                            <label className="flex items-center gap-1.5 text-[11px] text-slate-300">
                              <input
                                type="checkbox"
                                checked={Boolean(confirmChecks[tool.id])}
                                onChange={(e) =>
                                  setConfirmChecks((prev) => ({ ...prev, [tool.id]: e.target.checked }))
                                }
                              />
                              Confirm execution
                            </label>
                            <button
                              onClick={() => handleInvoke(tool)}
                              className="inline-flex items-center gap-1 rounded bg-cyan-600 px-3 py-1 text-[11px] font-medium text-white hover:bg-cyan-500"
                            >
                              <Play className="h-3 w-3" /> Invoke Tool
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {(srv.executions || []).length > 0 && (
                <div className="mt-4 border-t border-border pt-3">
                  <div className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                    Recent Audited Executions
                  </div>
                  <div className="space-y-1.5">
                    {srv.executions.map((ex) => (
                      <div key={ex.id} className="flex items-center justify-between rounded border border-border bg-canvas px-2.5 py-1.5 font-mono text-[11px]">
                        <span className="text-slate-300">
                          {new Date(ex.executedAt).toLocaleString()} · {ex.durationMs ?? 0}ms
                        </span>
                        <StatusBadge status={ex.status} />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
