'use client';

import { useEffect, useState } from 'react';
import { Activity, Plus } from 'lucide-react';
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatusBadge } from '@/components/ui/Primitives';

export default function ObservabilityPage() {
  const { activeProjectId } = useAuth();
  const [data, setData] = useState({ sources: [], metrics: [] });

  async function load() {
    if (!activeProjectId) return;
    const res = await api.getObservabilityMetrics(activeProjectId).catch(() => ({ sources: [], metrics: [] }));
    setData(res);
  }

  useEffect(() => {
    load();
  }, [activeProjectId]);

  async function addSource() {
    if (!activeProjectId) return;
    await api.createTelemetrySource(activeProjectId, { sourceType: 'OPENTELEMETRY' });
    await load();
  }

  const chartData = [...(data.metrics || [])]
    .reverse()
    .map((m) => ({
      time: new Date(m.windowStart).toLocaleTimeString(),
      p95Ms: m.p95Ms ?? 0,
      p50Ms: m.p50Ms ?? 0,
    }));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Observability Intelligence</h1>
          <p className="text-xs text-slate-400">
            OpenTelemetry, Sentry, and custom ingestion endpoints with anomaly detection mapped to repository code.
          </p>
        </div>
        <button
          onClick={addSource}
          disabled={!activeProjectId}
          className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
        >
          <Plus className="h-3.5 w-3.5" /> Create OTel Ingestion Endpoint
        </button>
      </div>

      <Card title="Ingestion Sources">
        {!data.sources?.length ? (
          <EmptyState
            icon={Activity}
            title="No telemetry sources configured"
            description="Create an OpenTelemetry ingestion endpoint or connect Sentry in Integrations."
          />
        ) : (
          <div className="space-y-2 font-mono text-xs">
            {data.sources.map((s) => (
              <div key={s.id} className="flex items-center justify-between rounded bg-panel px-3 py-2">
                <span>
                  {s.sourceType} → <span className="text-cyan-300">/api/v1/telemetry/ingest/{s.endpointSlug}</span>
                </span>
                <StatusBadge status={s.status} />
              </div>
            ))}
          </div>
        )}
      </Card>

      {chartData.length > 0 && (
        <Card title="API Latency Timeline (p50 / p95 ms)">
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={chartData}>
                <XAxis dataKey="time" stroke="#64748B" fontSize={11} />
                <YAxis stroke="#64748B" fontSize={11} />
                <Tooltip contentStyle={{ backgroundColor: '#0F1623', borderColor: '#222E44', fontSize: 12 }} />
                <Line type="monotone" dataKey="p95Ms" stroke="#F59E0B" strokeWidth={2} dot={false} />
                <Line type="monotone" dataKey="p50Ms" stroke="#3B82F6" strokeWidth={2} dot={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        </Card>
      )}
    </div>
  );
}
