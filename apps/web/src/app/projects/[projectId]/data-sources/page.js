'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Database,
  Plug,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api-client';
import { Card, StatCard, StatusBadge } from '@/components/ui/Primitives';

export default function ProjectDataSourcesProfilePage() {
  const params = useParams();
  const projectId = params?.projectId;

  const [profile, setProfile] = useState(null);
  const [connectProvider, setConnectProvider] = useState('');
  const [token, setToken] = useState('');
  const [fieldA, setFieldA] = useState('');
  const [fieldB, setFieldB] = useState('');
  const [fixtureMode, setFixtureMode] = useState(false);

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    try {
      const res = await api.getProjectDataSources(projectId);
      setProfile(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleConnect(e) {
    e.preventDefault();
    if (!connectProvider) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const cfg = { fixtureMode };
      if (connectProvider === 'SENTRY') {
        if (fieldA) cfg.orgSlug = fieldA;
        if (fieldB) cfg.projectSlug = fieldB;
      } else if (connectProvider === 'POSTHOG' || connectProvider === 'VERCEL') {
        if (fieldA) cfg.projectId = fieldA;
        if (fieldB && connectProvider === 'POSTHOG') cfg.host = fieldB;
        if (fieldB && connectProvider === 'VERCEL') cfg.teamId = fieldB;
      } else if (connectProvider === 'PROMETHEUS') {
        if (fieldA) cfg.baseUrl = fieldA;
      } else if (connectProvider === 'SLACK') {
        if (fieldA) cfg.defaultChannel = fieldA;
      } else if (connectProvider === 'MCP') {
        if (fieldA) cfg.serverUrl = fieldA;
        cfg.transport = fixtureMode ? 'FIXTURE' : 'HTTP';
      }

      const out = await api.connectProjectDataSource(projectId, {
        provider: connectProvider,
        credentials: token ? { token } : {},
        config: cfg,
        verifyNow: true,
        syncInitialNow: true,
      });
      setProfile(out.profile);
      setConnectProvider('');
      setToken('');
      setFieldA('');
      setFieldB('');
      setMessage(`${connectProvider} updated -> state ${out.integration?.status}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleSync(p) {
    if (!p.integration) return;
    setBusy(true);
    setError('');
    try {
      const res = await api.toggleProjectSourceSync(projectId, {
        integrationId: p.integration.id,
        isEnabled: !p.syncEnabled,
      });
      setProfile(res.profile);
      setMessage(`Synchronization ${!p.syncEnabled ? 'enabled' : 'disabled'} for ${p.displayName}.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSyncNow(p) {
    if (!p.integration) return;
    setBusy(true);
    setError('');
    try {
      await api.syncIntegration(p.integration.id, { projectId, mode: 'INCREMENTAL' });
      await load();
      setMessage(`Triggered incremental sync for ${p.displayName}.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveSource(provider) {
    if (!window.confirm(`Remove ${provider} from this project? Historical findings and suggestions will be preserved.`)) return;
    setBusy(true);
    setError('');
    try {
      const updated = await api.removeProjectDataSource(projectId, provider, true);
      setProfile(updated);
      setMessage(`Removed ${provider} from active project sources; historical analysis preserved.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (loading) return <p className="text-xs text-slate-400">Loading Project Intelligence Profile...</p>;
  if (!profile) {
    return (
      <div className="space-y-3 text-xs">
        <Link href="/projects" className="inline-flex items-center gap-1 text-blue-400">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Projects
        </Link>
        <p className="text-rose-300">{error || 'Project profile unavailable.'}</p>
      </div>
    );
  }

  const connectedCount = (profile.providers || []).filter((p) => ['CONNECTED', 'FIXTURE_BACKED'].includes(p.displayState)).length;
  const availableCaps = (profile.capabilities || []).filter((c) => c.status === 'AVAILABLE').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/projects" className="inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300">
            <ArrowLeft className="h-3.5 w-3.5" /> All Projects
          </Link>
          <div className="mt-1 flex items-center gap-3">
            <h1 className="text-lg font-semibold text-slate-100">
              {profile.projectName} — Data Sources & Evidence Profile
            </h1>
            <StatusBadge status={profile.analysisMode} />
          </div>
          <p className="text-xs text-slate-400">
            Unified view of selected providers, verified connections, data freshness, capability coverage, and missing context.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={load}
            className="inline-flex items-center gap-1 rounded border border-border bg-panel px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          <Link
            href={`/projects/new/sources?projectId=${projectId}`}
            className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
          >
            <Plug className="h-3.5 w-3.5" /> Manage Onboarding & Sources
          </Link>
        </div>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Analysis Mode" value={profile.analysisMode} hint="Derived from live evidence" tone="info" />
        <StatCard label="Verified Providers" value={connectedCount} hint="Connected or fixture-verified" tone="success" />
        <StatCard
          label="Available Capabilities"
          value={`${availableCaps}/${profile.capabilities?.length || 0}`}
          hint="Dynamic evidence readiness"
          tone="default"
        />
        <StatCard label="Linked Repositories" value={profile.repositoriesCount} hint={profile.latestArchitectureType || 'Unanalyzed'} tone="default" />
      </div>

      {/* A & C: Providers, Connection Status & Freshness */}
      <Card
        title="A & C. Connected & Selected Data Sources"
        subtitle="Selection is tracked separately from verified live connection and sync freshness."
      >
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-border text-[11px] uppercase text-slate-400">
              <tr>
                <th className="py-2 pr-3">Provider</th>
                <th className="py-2 pr-3">Category</th>
                <th className="py-2 pr-3">State</th>
                <th className="py-2 pr-3">Evidence</th>
                <th className="py-2 pr-3">Freshness / Last Sync</th>
                <th className="py-2 pr-3">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {(profile.providers || []).map((p) => (
                <tr key={p.provider}>
                  <td className="py-2.5 pr-3 font-medium text-slate-100">{p.displayName}</td>
                  <td className="py-2.5 pr-3 text-slate-400">{p.category}</td>
                  <td className="py-2.5 pr-3">
                    <StatusBadge status={p.displayState} />
                  </td>
                  <td className="py-2.5 pr-3">
                    <StatusBadge status={p.evidenceAvailability} />
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-400">
                    <div>{p.freshness?.freshness || 'NOT_APPLICABLE'}</div>
                    {p.freshness?.lastSyncedAt && (
                      <div className="text-[10px] text-slate-500">
                        Synced: {new Date(p.freshness.lastSyncedAt).toLocaleString()}
                      </div>
                    )}
                    {p.freshness?.lastErrorMessage && (
                      <div className="text-[10px] text-rose-300">{p.freshness.lastErrorMessage}</div>
                    )}
                  </td>
                  <td className="py-2.5 pr-3">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConnectProvider(p.provider)}
                        className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/20"
                      >
                        {p.integration ? 'Reconfigure' : 'Connect'}
                      </button>
                      {p.integration && (
                        <>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleSyncNow(p)}
                            className="rounded border border-border bg-panel px-2 py-1 text-[11px] text-slate-200 hover:bg-slate-800"
                          >
                            Sync
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleToggleSync(p)}
                            className="rounded border border-border bg-panel px-2 py-1 text-[11px] text-slate-300 hover:bg-slate-800"
                          >
                            {p.syncEnabled ? 'Disable Sync' : 'Enable Sync'}
                          </button>
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => handleRemoveSource(p.provider)}
                            className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                          >
                            <Trash2 className="h-3 w-3" /> Remove
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {connectProvider && (
          <form onSubmit={handleConnect} className="mt-4 space-y-3 rounded border border-cyan-500/40 bg-slate-900/70 p-4 text-xs">
            <div className="flex items-center justify-between font-semibold text-cyan-200">
              <span>Configure {connectProvider} for this project</span>
              <button type="button" onClick={() => setConnectProvider('')} className="text-slate-400">
                Cancel
              </button>
            </div>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <input
                type="password"
                placeholder="API Key / Access Token"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                className="rounded border border-border bg-panel px-3 py-2 text-slate-100"
              />
              <input
                type="text"
                placeholder="Primary Target (Org/Project/BaseURL)"
                value={fieldA}
                onChange={(e) => setFieldA(e.target.value)}
                className="rounded border border-border bg-panel px-3 py-2 text-slate-100"
              />
              <input
                type="text"
                placeholder="Secondary Config (Project Slug / Host)"
                value={fieldB}
                onChange={(e) => setFieldB(e.target.value)}
                className="rounded border border-border bg-panel px-3 py-2 text-slate-100"
              />
            </div>
            <label className="flex items-center gap-2 text-slate-300">
              <input type="checkbox" checked={fixtureMode} onChange={(e) => setFixtureMode(e.target.checked)} />
              Deterministic fixture verification mode
            </label>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3.5 py-2 font-medium text-white hover:bg-emerald-500"
            >
              <ShieldCheck className="h-3.5 w-3.5" /> Save & Verify Connection
            </button>
          </form>
        )}
      </Card>

      {/* B & D: Evidence Coverage & Capabilities Matrix */}
      <Card
        title="B & D. Evidence Coverage & Dynamic Analysis Capabilities"
        subtitle="Assesses which engineering and product questions PowerAI can currently answer with real evidence."
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3 text-xs">
          {(profile.capabilities || []).map((cap) => (
            <div key={cap.key} className="rounded border border-border bg-panel p-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-slate-100">{cap.capability}</span>
                <StatusBadge status={cap.status} />
              </div>
              <div className="mt-1 text-[11px] text-slate-400">Required: {cap.requiredEvidence}</div>
              <p className="mt-1.5 text-[11px] text-slate-300">{cap.reason}</p>
            </div>
          ))}
        </div>
      </Card>

      {/* E & F: Missing Context & Optional Recommendations */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="E. Active vs Missing Context" subtitle="Honest boundaries prevent fabricated metrics or ungrounded claims.">
          <div className="space-y-3 text-xs">
            <div className="rounded border border-emerald-500/30 bg-emerald-500/5 p-3">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-emerald-300">
                <CheckCircle2 className="h-4 w-4" /> Available Capabilities
              </div>
              <ul className="space-y-1 text-slate-300">
                {(profile.whatPowerAICanAnalyze || []).map((line, i) => (
                  <li key={i}>• {line}</li>
                ))}
              </ul>
            </div>
            <div className="rounded border border-amber-500/30 bg-amber-500/5 p-3">
              <div className="mb-1 flex items-center gap-1.5 font-semibold text-amber-300">
                <AlertTriangle className="h-4 w-4" /> Missing Context
              </div>
              {!profile.missingContext?.length ? (
                <p className="text-slate-300">All major evidence categories are available.</p>
              ) : (
                <ul className="space-y-1 text-slate-300">
                  {profile.missingContext.map((line, i) => (
                    <li key={i}>• {line}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Card>

        <Card title="F. Optional Source Recommendations" subtitle="Connect additional tools at any time without recreating your project.">
          {!profile.recommendations?.length ? (
            <div className="flex items-center gap-2 rounded border border-emerald-500/30 bg-emerald-500/5 p-3 text-xs text-emerald-200">
              <Database className="h-4 w-4" /> Core engineering, error, metrics, analytics, and deployment sources are configured.
            </div>
          ) : (
            <div className="space-y-2.5 text-xs">
              {profile.recommendations.map((rec) => (
                <div key={rec.provider} className="flex items-start justify-between gap-3 rounded border border-border bg-panel p-3">
                  <div>
                    <div className="font-semibold text-slate-100">{rec.title}</div>
                    <p className="mt-0.5 text-[11px] text-slate-400">{rec.description}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setConnectProvider(rec.provider)}
                    className="shrink-0 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] text-cyan-200 hover:bg-cyan-500/20"
                  >
                    Connect {rec.provider}
                  </button>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
