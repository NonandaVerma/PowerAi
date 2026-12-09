'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { ArrowLeft, CheckCircle2, RefreshCw, RotateCcw, Unplug, Webhook } from 'lucide-react';
import { api } from '@/lib/api-client';
import { Card, StatusBadge } from '@/components/ui/Primitives';

export default function IntegrationDetailPage() {
  const params = useParams();
  const integrationId = params?.integrationId;
  const [detail, setDetail] = useState(null);
  const [capabilities, setCapabilities] = useState(null);
  const [syncHistory, setSyncHistory] = useState([]);
  const [webhooks, setWebhooks] = useState([]);
  const [events, setEvents] = useState([]);
  const [webhookUrl, setWebhookUrl] = useState('https://powerai.local/api/v1/webhooks');
  const [webhookSecret, setWebhookSecret] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    if (!integrationId) return;
    setLoading(true);
    try {
      const [intData, runs, hooks, evts] = await Promise.all([
        api.getIntegrationDetail(integrationId),
        api.getIntegrationSyncHistory(integrationId).catch(() => []),
        api.getIntegrationWebhooks(integrationId).catch(() => []),
        api.getIntegrationEvents(integrationId).catch(() => []),
      ]);
      setDetail(intData);
      setSyncHistory(runs || []);
      setWebhooks(hooks || []);
      setEvents(evts || []);
      if (intData?.provider) {
        const caps = await api.getProviderCapabilities(intData.provider).catch(() => null);
        setCapabilities(caps);
        setWebhookUrl(`http://localhost:4000/api/v1/webhooks/${intData.provider.toLowerCase()}`);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [integrationId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleAction(fn, label) {
    setError('');
    setMessage('');
    try {
      await fn();
      await load();
      setMessage(`${label} completed.`);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleRegisterWebhook(e) {
    e.preventDefault();
    await handleAction(
      () =>
        api.registerIntegrationWebhook(integrationId, {
          endpointUrl: webhookUrl,
          events: capabilities?.supportedWebhookEvents || [],
          ...(webhookSecret ? { secret: webhookSecret } : {}),
        }),
      'Webhook registration'
    );
    setWebhookSecret('');
  }

  if (loading) return <p className="text-xs text-slate-400">Loading integration detail...</p>;
  if (!detail) {
    return (
      <div className="space-y-3">
        <Link href="/integrations" className="inline-flex items-center gap-1 text-xs text-blue-400">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Integrations
        </Link>
        <p className="text-xs text-rose-300">{error || 'Integration not found.'}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/integrations" className="mb-1 inline-flex items-center gap-1 text-xs text-blue-400 hover:text-blue-300">
            <ArrowLeft className="h-3.5 w-3.5" /> Integrations Catalog
          </Link>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-semibold text-slate-100">{detail.displayName}</h1>
            <StatusBadge status={detail.status} />
            {detail.fixtureBacked && (
              <span className="rounded border border-cyan-500/40 bg-cyan-500/10 px-2 py-0.5 font-mono text-[10px] text-cyan-300">
                FIXTURE-BACKED
              </span>
            )}
          </div>
          <p className="text-xs text-slate-400">
            Provider: {detail.provider} · Auth: {detail.authMethod} · Masked Secret: {detail.maskedCredential || 'None'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => handleAction(() => api.activateIntegrationConnection(detail.id), 'Connection check')}
            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300"
          >
            <CheckCircle2 className="h-3.5 w-3.5" /> Test & Reconnect
          </button>
          <button
            onClick={() => handleAction(() => api.syncIntegration(detail.id, { mode: 'INITIAL' }), 'Initial sync')}
            className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs text-blue-300"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Full Sync
          </button>
          <button
            onClick={() => {
              if (window.confirm(`Disconnect "${detail.displayName}"?`)) {
                handleAction(() => api.disconnectIntegration(detail.id), 'Disconnect');
              }
            }}
            className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-300"
          >
            <Unplug className="h-3.5 w-3.5" /> Disconnect
          </button>
        </div>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Health & Configuration" subtitle="Connection checks, scopes, and sanitized provider configuration.">
          <div className="space-y-2 text-xs">
            <div className="flex justify-between border-b border-border pb-1.5">
              <span className="text-slate-400">Health Status</span>
              <StatusBadge status={detail.healthStatus || 'NOT_CONFIGURED'} />
            </div>
            <div className="flex justify-between border-b border-border pb-1.5">
              <span className="text-slate-400">Last Verified</span>
              <span className="font-mono text-slate-200">{detail.lastVerifiedAt ? new Date(detail.lastVerifiedAt).toLocaleString() : 'Never'}</span>
            </div>
            <div className="flex justify-between border-b border-border pb-1.5">
              <span className="text-slate-400">Last Synced</span>
              <span className="font-mono text-slate-200">{detail.lastSyncedAt ? new Date(detail.lastSyncedAt).toLocaleString() : 'Never'}</span>
            </div>
            <div className="pt-1">
              <div className="mb-1 text-slate-400">Sanitized Configuration</div>
              <pre className="max-h-40 overflow-auto rounded border border-border bg-canvas p-2.5 font-mono text-[11px] text-slate-300">
                {JSON.stringify(detail.configJson || {}, null, 2)}
              </pre>
            </div>
          </div>
        </Card>

        <Card title="Webhooks & Subscriptions" subtitle="Verify signatures and bind webhook secrets cleanly.">
          <form onSubmit={handleRegisterWebhook} className="mb-4 space-y-2">
            <input
              type="text"
              required
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              className="w-full rounded border border-border bg-panel px-3 py-1.5 font-mono text-xs text-slate-100"
            />
            <input
              type="password"
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value)}
              placeholder="Webhook Signing Secret (encrypted at rest)"
              className="w-full rounded border border-border bg-panel px-3 py-1.5 font-mono text-xs text-slate-100"
            />
            <button
              type="submit"
              className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
            >
              <Webhook className="h-3.5 w-3.5" /> Register Webhook
            </button>
          </form>
          {!webhooks.length ? (
            <p className="text-xs text-slate-500">No webhooks registered for this integration.</p>
          ) : (
            <div className="space-y-2">
              {webhooks.map((w) => (
                <div key={w.id} className="rounded border border-border bg-panel p-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-[11px] text-slate-200">{w.endpointUrl}</span>
                    <StatusBadge status={w.status} />
                  </div>
                  <div className="mt-1 font-mono text-[11px] text-slate-500">Secret Hint: {w.secretHint || 'Default'}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card title="Synchronization History" subtitle="Cursor-tracked initial and incremental sync executions.">
        {!syncHistory.length ? (
          <p className="text-xs text-slate-500">No sync runs recorded yet.</p>
        ) : (
          <div className="space-y-2">
            {syncHistory.map((run) => (
              <div key={run.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-panel p-3 text-xs">
                <div>
                  <span className="font-medium text-slate-100">{run.mode} SYNC</span>
                  <span className="ml-2 font-mono text-[11px] text-slate-400">
                    Fetched {run.recordsFetched} · Normalized {run.recordsNormalized} · Deduplicated {run.recordsDeduplicated}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[11px] text-slate-500">{new Date(run.startedAt).toLocaleString()}</span>
                  <StatusBadge status={run.status} />
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="Recent Normalized Integration Events" subtitle="Idempotent event pipeline bridged to Findings, Metrics, Loops, and Audit.">
        {!events.length ? (
          <p className="text-xs text-slate-500">No events ingested yet.</p>
        ) : (
          <div className="space-y-2">
            {events.map((evt) => (
              <div key={evt.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-panel p-3 text-xs">
                <div>
                  <div className="font-medium text-slate-100">
                    {evt.eventType} <span className="font-mono text-[11px] text-slate-400">[{evt.environment}]</span>
                  </div>
                  <div className="font-mono text-[11px] text-slate-500">
                    Resource: {evt.resourceType || 'event'} · {evt.resourceId || evt.id}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={evt.status} />
                  {evt.status !== 'PROCESSED' && (
                    <button
                      onClick={() => handleAction(() => api.retryIntegrationEvent(evt.id), 'Event retry')}
                      className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 text-[11px] text-blue-300"
                    >
                      <RotateCcw className="h-3 w-3" /> Retry
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
