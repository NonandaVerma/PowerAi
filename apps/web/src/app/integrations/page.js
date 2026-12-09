'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  CheckCircle2,
  Cpu,
  ExternalLink,
  Plug,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unplug,
} from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatCard, StatusBadge } from '@/components/ui/Primitives';

export default function IntegrationsPage() {
  const { activeOrgId, activeProjectId, projects } = useAuth();
  const [providers, setProviders] = useState([]);
  const [connections, setConnections] = useState([]);
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [provider, setProvider] = useState('GITHUB');
  const [displayName, setDisplayName] = useState('GitHub Repository');
  const [bindProjectId, setBindProjectId] = useState('');
  const [token, setToken] = useState('');
  const [extraFieldA, setExtraFieldA] = useState('');
  const [extraFieldB, setExtraFieldB] = useState('');
  const [fixtureMode, setFixtureMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function load() {
    setLoading(true);
    try {
      const [provList, connList] = await Promise.all([
        api.getIntegrationProviders().catch(() => []),
        api.getIntegrations().catch(() => []),
      ]);
      setProviders(provList || []);
      setConnections(connList || []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (activeOrgId) load();
  }, [activeOrgId]);

  useEffect(() => {
    if (activeProjectId && !bindProjectId) {
      setBindProjectId(activeProjectId);
    }
  }, [activeProjectId, bindProjectId]);

  const categories = useMemo(() => {
    const set = new Set(providers.map((p) => p.category));
    return ['ALL', ...Array.from(set)];
  }, [providers]);

  const visibleProviders = useMemo(() => {
    if (categoryFilter === 'ALL') return providers;
    return providers.filter((p) => p.category === categoryFilter);
  }, [providers, categoryFilter]);

  function buildProviderConfig() {
    const cfg = { fixtureMode };
    if (provider === 'SENTRY') {
      if (extraFieldA) cfg.orgSlug = extraFieldA;
      if (extraFieldB) cfg.projectSlug = extraFieldB;
    } else if (provider === 'POSTHOG' || provider === 'VERCEL') {
      if (extraFieldA) cfg.projectId = extraFieldA;
      if (extraFieldB && provider === 'POSTHOG') cfg.host = extraFieldB;
      if (extraFieldB && provider === 'VERCEL') cfg.teamId = extraFieldB;
    } else if (provider === 'PROMETHEUS') {
      if (extraFieldA) cfg.baseUrl = extraFieldA;
    } else if (provider === 'GITHUB') {
      if (extraFieldA) cfg.owner = extraFieldA;
      if (extraFieldB) cfg.repo = extraFieldB;
    } else if (provider === 'SLACK') {
      if (extraFieldA) cfg.defaultChannel = extraFieldA;
    } else if (provider === 'MCP') {
      if (extraFieldA) cfg.serverUrl = extraFieldA;
      cfg.transport = fixtureMode ? 'FIXTURE' : 'HTTP';
    }
    return cfg;
  }

  async function handleConfigure(e) {
    e.preventDefault();
    setError('');
    setMessage('');
    try {
      const creds = token ? { token } : {};
      const payload = {
        provider,
        displayName,
        projectId: bindProjectId || null,
        credentials: creds,
        config: buildProviderConfig(),
      };
      const created = await api.connectIntegration(payload);
      setToken('');
      await load();
      setMessage(
        `Saved ${created.displayName} with status ${created.status}. Run "Verify / Connect" to test connectivity before promoting to CONNECTED.`
      );
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleConnectTest(id) {
    setBusyId(id);
    setError('');
    setMessage('');
    try {
      const res = await api.activateIntegrationConnection(id);
      await load();
      setMessage(
        res.verified
          ? `Connection check passed (${res.integration.status}): ${JSON.stringify(res.details)}`
          : `Connection check did not connect (${res.integration.status}): ${res.details?.error || 'Unconfigured'}`
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleSync(id, projectId) {
    setBusyId(id);
    setError('');
    setMessage('');
    try {
      const res = await api.syncIntegration(id, { projectId: projectId || activeProjectId || undefined, mode: 'INCREMENTAL' });
      await load();
      setMessage(
        `Sync ${res.syncRun.status}: fetched ${res.syncRun.recordsFetched}, normalized ${res.syncRun.recordsNormalized}, deduplicated ${res.syncRun.recordsDeduplicated}.${res.fixtureBacked ? ' (Fixture-backed)' : ''}`
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleDisconnect(id, name) {
    if (!window.confirm(`Disconnect "${name}"? Active syncing for this connection will pause.`)) return;
    setBusyId(id);
    setError('');
    try {
      await api.disconnectIntegration(id);
      await load();
      setMessage(`${name} disconnected.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleDelete(id, name) {
    if (!window.confirm(`Permanently remove "${name}" and its encrypted credential vault entry?`)) return;
    setBusyId(id);
    setError('');
    try {
      await api.deleteIntegration(id);
      await load();
      setMessage(`${name} deleted.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  const connectedCount = connections.filter((c) => c.status === 'CONNECTED').length;
  const fixtureCount = connections.filter((c) => c.fixtureBacked).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Integrations & Observability Ecosystem</h1>
          <p className="text-xs text-slate-400">
            Unified provider registry, AES-256-GCM credential vault, webhooks, incremental sync, and MCP governance.
          </p>
        </div>
        <Link
          href="/integrations/mcp"
          className="inline-flex items-center gap-1.5 rounded border border-cyan-500/40 bg-cyan-500/10 px-3.5 py-2 text-xs font-medium text-cyan-300 hover:bg-cyan-500/20"
        >
          <Cpu className="h-3.5 w-3.5" /> MCP Servers & Tools
        </Link>
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Registry Providers" value={providers.length} hint="Extensible provider adapters" tone="info" />
        <StatCard label="Configured Connections" value={connections.length} hint={`${fixtureCount} fixture-backed`} />
        <StatCard label="Verified Connected" value={connectedCount} hint="Passed explicit connection check" tone="success" />
        <StatCard
          label="Vault Security"
          value="AES-256-GCM"
          hint="Secrets never returned in plaintext"
          tone="default"
        />
      </div>

      {error && (
        <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>
      )}
      {message && (
        <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>
      )}

      {/* Registry Catalog */}
      <Card
        title="Provider Registry & Capability Matrix"
        subtitle="Providers default to NOT_CONFIGURED until credentials or local fixture mode are saved and tested."
        action={
          <div className="flex flex-wrap gap-1.5">
            {categories.map((cat) => (
              <button
                key={cat}
                onClick={() => setCategoryFilter(cat)}
                className={`rounded border px-2.5 py-1 text-[11px] font-medium transition ${
                  categoryFilter === cat
                    ? 'border-blue-500/50 bg-blue-500/15 text-blue-300'
                    : 'border-border bg-panel text-slate-400 hover:text-slate-200'
                }`}
              >
                {cat}
              </button>
            ))}
          </div>
        }
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {visibleProviders.map((prov) => {
            const matching = connections.find((c) => c.provider === prov.providerId);
            return (
              <div key={prov.providerId} className="flex flex-col justify-between rounded-md border border-border bg-panel p-4">
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="text-sm font-medium text-slate-100">{prov.displayName}</div>
                      <div className="text-[11px] text-slate-400">{prov.category}</div>
                    </div>
                    <StatusBadge status={matching ? matching.status : 'NOT_CONFIGURED'} />
                  </div>
                  <p className="mt-2 text-xs text-slate-400">{prov.description}</p>
                  <div className="mt-3 flex flex-wrap gap-1">
                    {(prov.capabilities || []).slice(0, 5).map((cap) => (
                      <span
                        key={cap}
                        className="rounded border border-slate-700 bg-surface px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                      >
                        {cap}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="mt-3 flex items-center justify-between border-t border-border pt-2.5 text-[11px] text-slate-500">
                  <span>Auth: {(prov.supportedAuthMethods || []).join(', ')}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setProvider(prov.providerId);
                      setDisplayName(`${prov.displayName} Integration`);
                    }}
                    className="font-medium text-blue-400 hover:text-blue-300"
                  >
                    Configure →
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        <Card
          className="lg:col-span-2"
          title="Configure Provider Connection"
          subtitle="Credentials are masked in inputs and encrypted before persistence."
        >
          <form onSubmit={handleConfigure} className="space-y-3">
            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Provider</label>
              <select
                value={provider}
                onChange={(e) => {
                  setProvider(e.target.value);
                  setDisplayName(`${e.target.value} Integration`);
                  setExtraFieldA('');
                  setExtraFieldB('');
                }}
                className="w-full rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
              >
                {providers.map((p) => (
                  <option key={p.providerId} value={p.providerId}>
                    {p.displayName} ({p.category})
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Connection Name</label>
              <input
                type="text"
                required
                value={displayName}
                onChange={(e) => setDisplayName(e.target.value)}
                className="w-full rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Bind to Project (Optional)</label>
              <select
                value={bindProjectId}
                onChange={(e) => setBindProjectId(e.target.value)}
                className="w-full rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
              >
                <option value="">Organization-wide</option>
                {(projects || []).map((proj) => (
                  <option key={proj.id} value={proj.id}>
                    {proj.name}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-slate-400">Secret Token / API Key / Webhook URL</label>
              <input
                type="password"
                autoComplete="new-password"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Stored encrypted at rest (leave blank for NOT_CONFIGURED / Fixture)"
                className="w-full rounded border border-border bg-panel px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>

            {provider === 'SENTRY' && (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={extraFieldA}
                  onChange={(e) => setExtraFieldA(e.target.value)}
                  placeholder="Sentry orgSlug"
                  className="rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
                />
                <input
                  type="text"
                  value={extraFieldB}
                  onChange={(e) => setExtraFieldB(e.target.value)}
                  placeholder="Sentry projectSlug"
                  className="rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
                />
              </div>
            )}

            {(provider === 'POSTHOG' || provider === 'VERCEL' || provider === 'GITHUB') && (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={extraFieldA}
                  onChange={(e) => setExtraFieldA(e.target.value)}
                  placeholder={provider === 'GITHUB' ? 'Owner (optional)' : 'External Project ID'}
                  className="rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
                />
                <input
                  type="text"
                  value={extraFieldB}
                  onChange={(e) => setExtraFieldB(e.target.value)}
                  placeholder={
                    provider === 'GITHUB' ? 'Repo slug' : provider === 'POSTHOG' ? 'PostHog Host' : 'Vercel Team ID'
                  }
                  className="rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
                />
              </div>
            )}

            {provider === 'PROMETHEUS' && (
              <input
                type="text"
                value={extraFieldA}
                onChange={(e) => setExtraFieldA(e.target.value)}
                placeholder="Prometheus Base URL (e.g., https://prom.internal:9090)"
                className="w-full rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
              />
            )}

            {provider === 'SLACK' && (
              <input
                type="text"
                value={extraFieldA}
                onChange={(e) => setExtraFieldA(e.target.value)}
                placeholder="Default Channel (e.g., #engineering-alerts)"
                className="w-full rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
              />
            )}

            <label className="flex items-center gap-2 text-xs text-slate-300">
              <input
                type="checkbox"
                checked={fixtureMode}
                onChange={(e) => setFixtureMode(e.target.checked)}
                className="rounded border-border bg-panel"
              />
              Enable deterministic Demo / Fixture-backed mode (no external credentials required)
            </label>

            <button
              type="submit"
              className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500"
            >
              <Plug className="h-3.5 w-3.5" /> Save Configuration
            </button>
          </form>
        </Card>

        <Card
          className="lg:col-span-3"
          title="Configured Integrations"
          subtitle="Test connectivity before marking CONNECTED; inspect events, webhooks, and incremental sync runs."
        >
          {loading ? (
            <p className="text-xs text-slate-400">Loading integration vault...</p>
          ) : !connections.length ? (
            <EmptyState
              icon={ShieldCheck}
              title="No integrations configured"
              description="Configure a provider or enable deterministic Fixture mode on the left to test webhooks, sync, and cross-engine pipelines."
            />
          ) : (
            <div className="space-y-3">
              {connections.map((item) => (
                <div key={item.id} className="rounded-md border border-border bg-panel p-3.5 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2 font-medium text-slate-100">
                        <span>{item.displayName}</span>
                        <span className="font-mono text-[11px] text-slate-400">({item.provider})</span>
                        {item.fixtureBacked && (
                          <span className="rounded border border-cyan-500/40 bg-cyan-500/10 px-1.5 py-0.5 font-mono text-[10px] text-cyan-300">
                            FIXTURE-BACKED
                          </span>
                        )}
                      </div>
                      <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-slate-400">
                        <span>Secret: {item.maskedCredential || 'NOT_SET'}</span>
                        <span>Health: {item.healthStatus}</span>
                        <span>Last Sync: {item.lastSyncedAt ? new Date(item.lastSyncedAt).toLocaleString() : 'Never'}</span>
                      </div>
                      {item.lastErrorMessage && (
                        <div className="mt-1 text-[11px] text-rose-400">Error: {item.lastErrorMessage}</div>
                      )}
                    </div>
                    <StatusBadge status={item.status} />
                  </div>

                  <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-2.5">
                    <button
                      disabled={busyId === item.id}
                      onClick={() => handleConnectTest(item.id)}
                      className="inline-flex items-center gap-1 rounded border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300 hover:bg-emerald-500/20"
                    >
                      <CheckCircle2 className="h-3 w-3" /> Test & Connect
                    </button>
                    <button
                      disabled={busyId === item.id}
                      onClick={() => handleSync(item.id, item.projectId)}
                      className="inline-flex items-center gap-1 rounded border border-blue-500/30 bg-blue-500/10 px-2.5 py-1 text-[11px] text-blue-300 hover:bg-blue-500/20"
                    >
                      <RefreshCw className="h-3 w-3" /> Sync Now
                    </button>
                    <Link
                      href={`/integrations/${item.id}`}
                      className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2.5 py-1 text-[11px] text-slate-200 hover:border-slate-500"
                    >
                      <Activity className="h-3 w-3" /> Details <ExternalLink className="h-2.5 w-2.5" />
                    </Link>
                    {item.status !== 'DISCONNECTED' && (
                      <button
                        disabled={busyId === item.id}
                        onClick={() => handleDisconnect(item.id, item.displayName)}
                        className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2.5 py-1 text-[11px] text-amber-300 hover:border-amber-500/40"
                      >
                        <Unplug className="h-3 w-3" /> Disconnect
                      </button>
                    )}
                    <button
                      disabled={busyId === item.id}
                      onClick={() => handleDelete(item.id, item.displayName)}
                      className="ml-auto inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 text-[11px] text-rose-400 hover:border-rose-500/40"
                    >
                      <Trash2 className="h-3 w-3" /> Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
