'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useSearchParams } from 'next/navigation';
import { Activity, ArrowLeft, Pause, Play, RefreshCw, ShieldAlert } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, StatCard, StatusBadge } from '@/components/ui/Primitives';

function LoopDetailInner() {
  const params = useParams();
  const searchParams = useSearchParams();
  const { activeProjectId } = useAuth();
  const loopId = params?.loopId;
  const projectId = searchParams?.get('projectId') || activeProjectId;

  const [detail, setDetail] = useState(null);
  const [goalProgress, setGoalProgress] = useState(null);
  const [wfStatus, setWfStatus] = useState(null);
  const [cadence, setCadence] = useState('*/15 * * * *');
  const [maxExec, setMaxExec] = useState('12');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    if (!loopId || !projectId) return;
    setLoading(true);
    try {
      const [loopData, wfData] = await Promise.all([
        api.getLoopDetail(projectId, loopId),
        api.getLoopWorkflow(projectId, loopId).catch(() => null),
      ]);
      setDetail(loopData);
      setWfStatus(wfData);
      setCadence(loopData?.scheduleCron || '*/15 * * * *');
      setMaxExec(String(loopData?.budgetConfig?.maxExecutionsPerDay ?? 12));
      if (loopData?.goalId) {
        const gp = await api.getGoalProgress(projectId, loopData.goalId).catch(() => null);
        setGoalProgress(gp);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [loopId, projectId]);

  useEffect(() => {
    load();
  }, [load]);

  async function runAction(fn, label) {
    setError('');
    setMessage('');
    try {
      await fn();
      await load();
      setMessage(`${label} succeeded.`);
    } catch (err) {
      setError(err.message);
    }
  }

  if (loading) return <p className="text-xs text-slate-400">Loading improvement loop detail...</p>;
  if (!detail) {
    return (
      <div className="space-y-3">
        <Link href="/loops" className="inline-flex items-center gap-1 text-xs text-blue-400">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Improvement Loops
        </Link>
        <p className="text-xs text-rose-300">{error || 'Loop not found for active project.'}</p>
      </div>
    );
  }

  const prog = goalProgress?.progress || {};

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link href="/loops" className="mb-1 inline-flex items-center gap-1 text-xs text-blue-400">
            <ArrowLeft className="h-3.5 w-3.5" /> Improvement Loops
          </Link>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-lg font-semibold text-slate-100">{detail.name}</h1>
            <StatusBadge status={detail.status} />
            <StatusBadge status={detail.healthStatus || 'HEALTHY'} />
          </div>
          <p className="text-xs text-slate-400">
            Workflow ID: {detail.temporalWorkflowId || 'Not activated'} · Schedule: {detail.scheduleCron} (
            {detail.scheduleEnabled === false ? 'Stopped' : 'Active'})
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => runAction(() => api.runLoopExecution(projectId, loopId, {}), 'Manual cycle run')}
            className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
          >
            <Play className="h-3.5 w-3.5" /> Run Cycle Now
          </button>
          {detail.status === 'PAUSED' ? (
            <button
              onClick={() => runAction(() => api.resumeLoop(projectId, loopId), 'Loop resumed')}
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-300"
            >
              <Play className="h-3.5 w-3.5" /> Resume
            </button>
          ) : (
            <button
              onClick={() => runAction(() => api.pauseLoop(projectId, loopId), 'Loop paused')}
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-300"
            >
              <Pause className="h-3.5 w-3.5" /> Pause
            </button>
          )}
          <button
            onClick={() =>
              runAction(
                () =>
                  api.updateLoopSchedule(projectId, loopId, {
                    scheduleCron: detail.scheduleCron,
                    scheduleEnabled: detail.scheduleEnabled === false,
                  }),
                detail.scheduleEnabled === false ? 'Schedule enabled' : 'Future schedules stopped'
              )
            }
            className="rounded border border-border bg-panel px-3 py-1.5 text-xs text-slate-200"
          >
            {detail.scheduleEnabled === false ? 'Enable Schedule' : 'Stop Future Schedules'}
          </button>
        </div>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Current Workflow Stage" value={wfStatus?.live?.state?.currentStage || 'MONITORING'} tone="info" />
        <StatCard
          label="Goal Progress"
          value={prog.progressPercent !== null && prog.progressPercent !== undefined ? `${prog.progressPercent}%` : 'Pending Data'}
          hint={prog.sufficientData ? `Current ${prog.currentValue} vs target ${prog.targetValue ?? '—'}` : 'Insufficient real telemetry'}
          tone="success"
        />
        <StatCard
          label="Executions Today"
          value={`${detail.budgetUsage?.executionsToday ?? 0} / ${detail.budgetConfig?.maxExecutionsPerDay ?? 12}`}
          hint="Deterministic budget cap"
        />
        <StatCard label="Pending Approvals" value={(detail.approvals || []).filter((a) => a.status === 'PENDING').length} tone="warning" />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Goal & Schedule Policy" subtitle={detail.goal?.objective || 'Improvement goal'}>
          <div className="space-y-3 text-xs">
            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={cadence}
                onChange={(e) => setCadence(e.target.value)}
                className="rounded border border-border bg-panel px-3 py-1.5 font-mono text-slate-100"
              />
              <button
                onClick={() => runAction(() => api.updateLoopSchedule(projectId, loopId, { scheduleCron: cadence }), 'Schedule updated')}
                className="rounded border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-blue-300"
              >
                Update Cron
              </button>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-slate-400">Daily Execution Cap:</span>
              <input
                type="number"
                value={maxExec}
                onChange={(e) => setMaxExec(e.target.value)}
                className="w-20 rounded border border-border bg-panel px-2.5 py-1.5 font-mono text-slate-100"
              />
              <button
                onClick={() =>
                  runAction(
                    () => api.updateLoopBudget(projectId, loopId, { maxExecutionsPerDay: Number(maxExec) || 12, resetCooldown: true }),
                    'Budget & cooldown updated'
                  )
                }
                className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-3 py-1.5 text-emerald-300"
              >
                <RefreshCw className="h-3 w-3" /> Save Budget / Reset Cooldown
              </button>
            </div>
            {detail.budgetUsage?.lastBlockedReason && (
              <div className="flex items-center gap-2 rounded border border-amber-500/40 bg-amber-500/10 p-2 text-amber-200">
                <ShieldAlert className="h-4 w-4 shrink-0" /> {detail.budgetUsage.lastBlockedReason}
              </div>
            )}
          </div>
        </Card>

        <Card title="Connected Integrations" subtitle="Configured data & deployment sources for this project.">
          {!(detail.integrations || []).length ? (
            <p className="text-xs text-slate-500">No external integrations bound yet; internal telemetry remains active.</p>
          ) : (
            <div className="space-y-2">
              {detail.integrations.map((i) => (
                <div key={i.id} className="flex items-center justify-between rounded border border-border bg-panel p-2.5 text-xs">
                  <div>
                    <span className="font-medium text-slate-100">{i.displayName}</span>{' '}
                    <span className="font-mono text-[11px] text-slate-400">({i.provider})</span>
                  </div>
                  <StatusBadge status={i.status} />
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card title="Execution History" subtitle="Click any execution to inspect all 11 lifecycle stages from Observation through Reflection.">
        {!(detail.executions || []).length ? (
          <p className="text-xs text-slate-500">No executions triggered yet. Click "Run Cycle Now" above to start.</p>
        ) : (
          <div className="space-y-2">
            {detail.executions.map((ex) => (
              <div key={ex.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-panel p-3 text-xs">
                <div>
                  <Link href={`/loops/executions/${ex.id}`} className="font-mono font-medium text-blue-400 hover:underline">
                    {ex.id}
                  </Link>
                  <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                    Trigger: {ex.triggerSource} · Stage: {ex.currentStage || ex.status} · Started: {new Date(ex.startedAt).toLocaleString()}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <StatusBadge status={ex.status} />
                  <Link
                    href={`/loops/executions/${ex.id}`}
                    className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2.5 py-1 text-[11px] text-slate-200"
                  >
                    <Activity className="h-3 w-3" /> Timeline
                  </Link>
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Recent Suggestions & Reflections">
          <div className="space-y-2 text-xs">
            {(detail.suggestions || []).slice(0, 5).map((s) => (
              <div key={s.id} className="rounded border border-border bg-panel p-2.5">
                <div className="flex justify-between">
                  <span className="font-medium text-slate-100">{s.problemStatement}</span>
                  <StatusBadge status={s.status} />
                </div>
              </div>
            ))}
            {(detail.reflections || []).slice(0, 3).map((r) => (
              <Link
                key={r.id}
                href={`/reflections/${r.id}`}
                className="block rounded border border-cyan-500/30 bg-cyan-500/5 p-2.5 hover:border-cyan-400"
              >
                <div className="flex justify-between">
                  <span className="font-medium text-cyan-200">{r.overallOutcome}</span>
                  <StatusBadge status={r.deploymentOutcome} />
                </div>
                <p className="mt-1 text-slate-400">{r.summary}</p>
              </Link>
            ))}
            {!(detail.suggestions || []).length && !(detail.reflections || []).length && (
              <p className="text-slate-500">No suggestions or reflection reports linked to this loop yet.</p>
            )}
          </div>
        </Card>

        <Card title="Lifecycle Event Log">
          {!(detail.events || []).length ? (
            <p className="text-xs text-slate-500">No loop events recorded yet.</p>
          ) : (
            <div className="max-h-80 space-y-2 overflow-auto text-xs">
              {detail.events.map((ev) => (
                <div key={ev.id} className="rounded border border-border bg-panel p-2.5">
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className="text-slate-200">{ev.eventType}</span>
                    <span className="text-slate-500">{new Date(ev.createdAt).toLocaleString()}</span>
                  </div>
                  <p className="mt-1 text-slate-400">{ev.summary}</p>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

export default function LoopDetailPage() {
  return (
    <Suspense fallback={<p className="text-xs text-slate-400">Loading loop workspace...</p>}>
      <LoopDetailInner />
    </Suspense>
  );
}
