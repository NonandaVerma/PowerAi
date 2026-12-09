'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  Database,
  Plus,
  RefreshCw,
  Scale,
} from 'lucide-react';
import { Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatCard, StatusBadge } from '@/components/ui/Primitives';

const CATEGORIES = ['ALL', 'PERFORMANCE', 'RELIABILITY', 'PRODUCT_UX', 'ENGINEERING_QUALITY', 'INFRASTRUCTURE'];

function comparisonTone(status) {
  if (status === 'IMPROVED') return 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300';
  if (status === 'REGRESSED' || status === 'MIXED') return 'border-rose-500/40 bg-rose-500/15 text-rose-300';
  if (status === 'UNCHANGED') return 'border-sky-500/40 bg-sky-500/15 text-sky-300';
  return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
}

export default function MetricsWorkspace({ explicitProjectId = null }) {
  const { activeProjectId } = useAuth();
  const projectId = explicitProjectId || activeProjectId;

  const [overview, setOverview] = useState(null);
  const [history, setHistory] = useState([]);
  const [categoryFilter, setCategoryFilter] = useState('ALL');
  const [environment, setEnvironment] = useState('production');
  const [selectedMetric, setSelectedMetric] = useState('');
  const [activeTab, setActiveTab] = useState('explorer'); // explorer | baselines | comparisons
  const [newMetricName, setNewMetricName] = useState('');
  const [newMetricVal, setNewMetricVal] = useState('');
  const [providerChoice, setProviderChoice] = useState('INTERNAL');
  const [busy, setBusy] = useState(null);
  const [banner, setBanner] = useState('');
  const [error, setError] = useState('');

  const loadAll = useCallback(async () => {
    if (!projectId) return;
    try {
      const ov = await api.getMetricsOverview(projectId, `environment=${encodeURIComponent(environment)}`);
      setOverview(ov);
      const defs = ov?.definitions || [];
      if (defs.length > 0) {
        setSelectedMetric((prev) => (prev && defs.some((d) => d.name === prev) ? prev : defs[0].name));
      }
    } catch (err) {
      setError(err.message);
    }
  }, [projectId, environment]);

  const loadHistory = useCallback(async () => {
    if (!projectId) return;
    try {
      const qs = new URLSearchParams({
        environment,
        ...(selectedMetric ? { metricName: selectedMetric } : {}),
        limit: '100',
      }).toString();
      const res = await api.getMetricHistory(projectId, qs);
      setHistory(Array.isArray(res?.items) ? res.items : []);
    } catch {
      setHistory([]);
    }
  }, [projectId, environment, selectedMetric]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const definitions = useMemo(() => {
    const list = overview?.definitions || [];
    if (categoryFilter === 'ALL') return list;
    return list.filter((d) => d.category === categoryFilter);
  }, [overview, categoryFilter]);

  const chartData = useMemo(
    () =>
      [...history]
        .reverse()
        .map((obs) => ({
          time: new Date(obs.timestamp).toLocaleTimeString(),
          value: obs.value,
          source: obs.source,
        })),
    [history]
  );

  async function handleIngestObservation(e) {
    e.preventDefault();
    if (!projectId || !newMetricName.trim() || newMetricVal === '') return;
    setBusy('ingest');
    setError('');
    setBanner('');
    try {
      const res = await api.ingestMetricObservations(projectId, {
        source: 'MANUAL_UI',
        environment,
        observation: {
          name: newMetricName.trim(),
          value: Number(newMetricVal),
          environment,
        },
      });
      setBanner(`Ingested ${res.ingestedCount} observation(s) for ${newMetricName.trim()}.`);
      setNewMetricName('');
      setNewMetricVal('');
      await Promise.all([loadAll(), loadHistory()]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function handleCollect() {
    if (!projectId) return;
    setBusy('collect');
    setError('');
    setBanner('');
    try {
      const res = await api.collectMetrics(projectId, { provider: providerChoice, environment });
      setBanner(
        `Collection (${providerChoice}) status: ${res.collection?.status}. Records collected: ${res.collection?.recordsCollected ?? 0}. ${res.collection?.metadata?.message || ''}`
      );
      await Promise.all([loadAll(), loadHistory()]);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function handleCaptureBaseline(metricName) {
    if (!projectId || !metricName) return;
    setBusy(`base_${metricName}`);
    setError('');
    setBanner('');
    try {
      const res = await api.captureBaseline(projectId, {
        metricName,
        environment,
        aggregationType: 'WINDOW_AVERAGE',
      });
      setBanner(
        `Baseline for ${metricName}: ${res.status} (samples=${res.sampleSize}, value=${res.baselineValue ?? 'N/A'})`
      );
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  async function handleCompareAll() {
    if (!projectId) return;
    setBusy('compare');
    setError('');
    setBanner('');
    try {
      const res = await api.compareMetrics(projectId, { environment });
      setBanner(
        `Evaluated ${res.comparisons?.length || 0} metric comparison(s). Summary status: ${res.summaryStatus}. Regressions: ${res.regressions?.length || 0}.`
      );
      setActiveTab('comparisons');
      await loadAll();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(null);
    }
  }

  if (!projectId) {
    return (
      <EmptyState
        icon={BarChart3}
        title="No project selected"
        description="Select a project to explore production metric definitions, baselines, and comparisons."
      />
    );
  }

  const summary = overview?.summary || {};

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Production Metrics &amp; Baseline Center</h1>
          <p className="text-xs text-slate-400">
            Provider-independent metrics explorer, baseline capture, before/after comparisons, and regression detection.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={environment}
            onChange={(e) => setEnvironment(e.target.value)}
            className="rounded border border-border bg-panel px-2.5 py-1.5 text-xs text-slate-200"
          >
            <option value="production">production</option>
            <option value="staging">staging</option>
            <option value="development">development</option>
          </select>
          <select
            value={providerChoice}
            onChange={(e) => setProviderChoice(e.target.value)}
            className="rounded border border-border bg-panel px-2.5 py-1.5 text-xs text-slate-200"
          >
            <option value="INTERNAL">INTERNAL Telemetry</option>
            <option value="REST_JSON">REST_JSON</option>
            <option value="SENTRY">SENTRY</option>
            <option value="POSTHOG">POSTHOG</option>
            <option value="VERCEL">VERCEL</option>
            <option value="PROMETHEUS">PROMETHEUS</option>
          </select>
          <button
            type="button"
            onClick={handleCollect}
            disabled={!!busy}
            className="inline-flex items-center gap-1.5 rounded border border-blue-500/40 bg-blue-600/20 px-3 py-1.5 text-xs font-medium text-blue-200 hover:bg-blue-600/30"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {busy === 'collect' ? 'Collecting...' : 'Collect Metrics'}
          </button>
          <button
            type="button"
            onClick={handleCompareAll}
            disabled={!!busy}
            className="inline-flex items-center gap-1.5 rounded border border-emerald-500/40 bg-emerald-600/20 px-3 py-1.5 text-xs font-medium text-emerald-200 hover:bg-emerald-600/30"
          >
            <Scale className="h-3.5 w-3.5" />
            Run Comparison
          </button>
        </div>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">{error}</div>}
      {banner && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200">{banner}</div>}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Tracked Metrics" value={summary.totalDefinitions ?? 0} hint={`Environment: ${environment}`} tone="info" />
        <StatCard label="Healthy / Improved" value={summary.healthyMetrics ?? 0} hint="Within target or positive delta" tone="success" />
        <StatCard label="Regressed / Mixed" value={summary.regressedMetrics ?? 0} hint="Adverse movement flagged" tone="danger" />
        <StatCard
          label="Pending / Insufficient"
          value={summary.pendingOrInsufficientMetrics ?? 0}
          hint={`Latest collection: ${summary.latestCollection?.status || 'None yet'}`}
          tone="warning"
        />
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2">
        {[
          { id: 'explorer', label: 'Metric Explorer', icon: Activity },
          { id: 'baselines', label: `Baselines (${(overview?.baselines || []).length})`, icon: Database },
          { id: 'comparisons', label: `Before/After Comparisons (${(overview?.comparisons || []).length})`, icon: Scale },
        ].map((t) => {
          const Icon = t.icon;
          return (
            <button
              type="button"
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium ${
                activeTab === t.id ? 'bg-blue-600/25 text-blue-200' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {t.label}
            </button>
          );
        })}
        <Link
          href="/reflections"
          className="ml-auto rounded border border-border bg-panel px-3 py-1 text-xs text-slate-200 hover:bg-slate-800"
        >
          Open Reflection Center →
        </Link>
      </div>

      {activeTab === 'explorer' && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-4 lg:col-span-4">
            <Card
              title="Metric Definitions"
              action={
                <select
                  value={categoryFilter}
                  onChange={(e) => setCategoryFilter(e.target.value)}
                  className="rounded border border-border bg-panel px-2 py-1 text-[11px] text-slate-200"
                >
                  {CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              }
            >
              {!definitions.length ? (
                <EmptyState
                  icon={Activity}
                  title="No metrics recorded yet"
                  description="Ingest metric observations or collect internal OpenTelemetry data to register metrics."
                />
              ) : (
                <div className="space-y-2">
                  {definitions.map((d) => (
                    <button
                      type="button"
                      key={d.id}
                      onClick={() => setSelectedMetric(d.name)}
                      className={`w-full rounded border p-2.5 text-left text-xs ${
                        selectedMetric === d.name
                          ? 'border-blue-500/60 bg-blue-500/10'
                          : 'border-border bg-panel/40 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-mono font-medium text-slate-100">{d.name}</span>
                        <span className="font-mono text-[10px] text-slate-400">{d.unit}</span>
                      </div>
                      <div className="mt-1 flex items-center justify-between font-mono text-[10px] text-slate-400">
                        <span>{d.category}</span>
                        <span>{d.direction}</span>
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </Card>

            <Card title="Record Observation">
              <form onSubmit={handleIngestObservation} className="space-y-2.5 text-xs">
                <input
                  type="text"
                  required
                  placeholder="Metric name (e.g. api_latency, conversion_rate)"
                  value={newMetricName}
                  onChange={(e) => setNewMetricName(e.target.value)}
                  className="w-full rounded border border-border bg-panel px-2.5 py-1.5 text-slate-100"
                />
                <input
                  type="number"
                  step="any"
                  required
                  placeholder="Observed numeric value"
                  value={newMetricVal}
                  onChange={(e) => setNewMetricVal(e.target.value)}
                  className="w-full rounded border border-border bg-panel px-2.5 py-1.5 text-slate-100"
                />
                <button
                  type="submit"
                  disabled={!!busy}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 font-medium text-white hover:bg-blue-500"
                >
                  <Plus className="h-3.5 w-3.5" /> Ingest Observation
                </button>
              </form>
            </Card>
          </div>

          <div className="space-y-4 lg:col-span-8">
            <Card
              title={`Time-Series History${selectedMetric ? `: ${selectedMetric}` : ''}`}
              subtitle={`Environment: ${environment} · Total samples loaded: ${history.length}`}
              action={
                selectedMetric && (
                  <button
                    type="button"
                    onClick={() => handleCaptureBaseline(selectedMetric)}
                    disabled={!!busy}
                    className="rounded border border-cyan-500/40 bg-cyan-600/20 px-2.5 py-1 text-xs font-medium text-cyan-200 hover:bg-cyan-600/30"
                  >
                    Capture Baseline Snapshot
                  </button>
                )
              }
            >
              {!chartData.length ? (
                <EmptyState
                  icon={BarChart3}
                  title="No historical observations in selected environment"
                  description="Missing metrics are never fabricated or treated as zero. Ingest observations or switch environment."
                />
              ) : (
                <div className="h-64 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData}>
                      <XAxis dataKey="time" stroke="#64748B" fontSize={11} />
                      <YAxis stroke="#64748B" fontSize={11} />
                      <Tooltip contentStyle={{ backgroundColor: '#0F1623', borderColor: '#222E44', fontSize: 12 }} />
                      <Line type="monotone" dataKey="value" stroke="#38BDF8" strokeWidth={2} dot />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </Card>
          </div>
        </div>
      )}

      {activeTab === 'baselines' && (
        <Card title="Metric Baselines History" subtitle="Pre-change measurements captured across goals and loop executions">
          {!(overview?.baselines || []).length ? (
            <EmptyState
              icon={Database}
              title="No metric baselines captured yet"
              description="Capture a baseline snapshot from the Metric Explorer or during Temporal loop execution."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] uppercase text-slate-400">
                    <th className="py-2 pr-3">Metric</th>
                    <th className="px-2 py-2">Status</th>
                    <th className="px-2 py-2">Value</th>
                    <th className="px-2 py-2">Aggregation</th>
                    <th className="px-2 py-2">Samples</th>
                    <th className="px-2 py-2">Environment</th>
                    <th className="pl-2 py-2">Captured At</th>
                  </tr>
                </thead>
                <tbody>
                  {(overview?.baselines || []).map((b) => (
                    <tr key={b.id} className="border-b border-border/60 text-slate-200">
                      <td className="py-2 pr-3 font-mono font-medium">{b.metricName}</td>
                      <td className="px-2 py-2">
                        <StatusBadge status={b.status} />
                      </td>
                      <td className="px-2 py-2 font-mono">
                        {b.baselineValue !== null && b.baselineValue !== undefined ? `${b.baselineValue} ${b.unit}` : 'UNAVAILABLE'}
                      </td>
                      <td className="px-2 py-2 font-mono">{b.aggregationType}</td>
                      <td className="px-2 py-2 font-mono">{b.sampleSize}</td>
                      <td className="px-2 py-2 font-mono">{b.environment}</td>
                      <td className="pl-2 py-2 font-mono text-slate-400">{new Date(b.capturedAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}

      {activeTab === 'comparisons' && (
        <Card title="Before vs After Metric Comparisons" subtitle="Direction-aware deterministic impact measurements">
          {!(overview?.comparisons || []).length ? (
            <EmptyState
              icon={Scale}
              title="No metric comparisons run yet"
              description="Click Run Comparison above after capturing a baseline and recording post-change observations."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border text-[11px] uppercase text-slate-400">
                    <th className="py-2 pr-3">Metric</th>
                    <th className="px-2 py-2">Direction</th>
                    <th className="px-2 py-2">Before (n)</th>
                    <th className="px-2 py-2">After (n)</th>
                    <th className="px-2 py-2">Abs Δ</th>
                    <th className="px-2 py-2">Rel % / pp</th>
                    <th className="px-2 py-2">Result</th>
                    <th className="pl-2 py-2">Confidence</th>
                  </tr>
                </thead>
                <tbody>
                  {(overview?.comparisons || []).map((c) => (
                    <tr key={c.id} className="border-b border-border/60 text-slate-200">
                      <td className="py-2 pr-3 font-mono font-medium">{c.metricDefinition?.name || c.metricDefinitionId}</td>
                      <td className="px-2 py-2 font-mono text-[11px] text-slate-400">{c.direction}</td>
                      <td className="px-2 py-2 font-mono">
                        {c.beforeValue ?? '—'} ({c.beforeSampleSize})
                      </td>
                      <td className="px-2 py-2 font-mono">
                        {c.afterValue ?? '—'} ({c.afterSampleSize})
                      </td>
                      <td className="px-2 py-2 font-mono">{c.absoluteChange ?? '—'}</td>
                      <td className="px-2 py-2 font-mono">
                        {c.percentageChange !== null && c.percentageChange !== undefined ? `${c.percentageChange}%` : '—'}
                        {c.percentagePointChange !== null && c.percentagePointChange !== undefined ? ` / ${c.percentagePointChange}pp` : ''}
                      </td>
                      <td className="px-2 py-2">
                        <span className={`inline-flex rounded border px-2 py-0.5 font-mono text-[11px] ${comparisonTone(c.comparisonStatus)}`}>
                          {c.comparisonStatus}
                        </span>
                      </td>
                      <td className="pl-2 py-2 font-mono">
                        {Math.round((c.confidence ?? 0) * 100)}%
                        {c.afterSampleSize < 3 && (
                          <AlertTriangle className="ml-1 inline h-3 w-3 text-amber-400" title="Insufficient sample count" />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
