'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, Ban, RotateCcw } from 'lucide-react';
import { api } from '@/lib/api-client';
import { Card, DiffViewer, StatusBadge } from '@/components/ui/Primitives';

const ORDERED_STAGES = [
  { key: 'OBSERVATION', label: '1. Observation' },
  { key: 'DETECTION', label: '2. Detection' },
  { key: 'SUGGESTIONS', label: '3. Suggestions' },
  { key: 'SOLUTIONS', label: '4. Solutions' },
  { key: 'CODING', label: '5. Coding (Sandbox)' },
  { key: 'VALIDATION', label: '6. Validation & Tests' },
  { key: 'APPROVAL', label: '7. Human Approval' },
  { key: 'PUBLISHING', label: '8. Publishing / PR' },
  { key: 'DEPLOYMENT', label: '9. Deployment' },
  { key: 'MEASUREMENT', label: '10. Measurement' },
  { key: 'REFLECTION', label: '11. Reflection' },
];

export default function ExecutionTimelinePage() {
  const params = useParams();
  const router = useRouter();
  const executionId = params?.executionId;
  const [exec, setExec] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    if (!executionId) return;
    setLoading(true);
    try {
      const res = await api.getExecutionDetail(executionId);
      setExec(res);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [executionId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleCancel() {
    if (!exec || !window.confirm('Cancel this in-flight loop execution cleanly?')) return;
    setError('');
    try {
      await api.cancelLoopExecution(exec.projectId, exec.loopId, exec.id, { reason: 'Cancelled via UI' });
      await load();
      setMessage('Execution cancelled cleanly; loop returned to MONITORING.');
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleRetry() {
    if (!exec) return;
    setError('');
    try {
      const res = await api.retryLoopExecution(exec.id);
      router.push(`/loops/executions/${res.execution.id}`);
    } catch (err) {
      setError(err.message);
    }
  }

  if (loading) return <p className="text-xs text-slate-400">Loading execution timeline...</p>;
  if (!exec) {
    return (
      <div className="space-y-3">
        <Link href="/loops" className="inline-flex items-center gap-1 text-xs text-blue-400">
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Loops
        </Link>
        <p className="text-xs text-rose-300">{error || 'Execution not found.'}</p>
      </div>
    );
  }

  const checkpoints = exec.stageCheckpoints || {};
  const isTerminal = Boolean(exec.completedAt || exec.cancelledAt);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <Link
            href={`/loops/${exec.loopId}?projectId=${exec.projectId}`}
            className="mb-1 inline-flex items-center gap-1 text-xs text-blue-400"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to {exec.loop?.name || 'Loop'}
          </Link>
          <div className="flex items-center gap-2.5">
            <h1 className="text-lg font-semibold text-slate-100">Execution {exec.id.slice(0, 8)} Lifecycle</h1>
            <StatusBadge status={exec.status} />
          </div>
          <p className="text-xs text-slate-400">
            Project: {exec.project?.name || exec.projectId} · Trigger: {exec.triggerSource} · Coalesced Events:{' '}
            {(exec.coalescedEventIds || []).length}
          </p>
        </div>

        <div className="flex gap-2">
          {!isTerminal && (
            <button
              onClick={handleCancel}
              className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-1.5 text-xs text-amber-300"
            >
              <Ban className="h-3.5 w-3.5" /> Cancel Execution
            </button>
          )}
          <button
            onClick={handleRetry}
            className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/10 px-3 py-1.5 text-xs text-blue-300"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Retry Execution
          </button>
        </div>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      <Card title="End-to-End 11-Stage Orchestration Timeline" subtitle="Unstarted stages remain explicitly NOT_STARTED until executed.">
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {ORDERED_STAGES.map((st) => {
            const cp = checkpoints[st.key] || { status: 'NOT_STARTED' };
            return (
              <div key={st.key} className="rounded-md border border-border bg-panel p-3.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-slate-100">{st.label}</span>
                  <StatusBadge status={cp.status || 'NOT_STARTED'} />
                </div>
                <div className="mt-2 space-y-1 font-mono text-[11px] text-slate-400">
                  <div>Started: {cp.startedAt ? new Date(cp.startedAt).toLocaleString() : '—'}</div>
                  <div>Completed: {cp.completedAt ? new Date(cp.completedAt).toLocaleString() : '—'}</div>
                  {cp.error && <div className="text-rose-400">Error: {cp.error}</div>}
                  {cp.refs && Object.keys(cp.refs).length > 0 && (
                    <pre className="mt-1 max-h-20 overflow-auto rounded bg-canvas p-1.5 text-[10px] text-slate-300">
                      {JSON.stringify(cp.refs, null, 2)}
                    </pre>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </Card>

      {exec.task && (
        <Card title={`Sandbox Coding Task: ${exec.task.title}`} subtitle={`Branch: ${exec.task.branchName || 'Pending'} · Commit: ${exec.task.resultingCommitSha || 'None'}`}>
          <div className="space-y-3">
            {(exec.task.codeChanges || []).map((c) => (
              <DiffViewer key={c.id} filePath={c.filePath} diffPatch={c.diffPatch} />
            ))}
          </div>
        </Card>
      )}

      {(exec.reflections || []).length > 0 && (
        <Card title="Reflection Outcomes">
          <div className="space-y-2 text-xs">
            {exec.reflections.map((r) => (
              <Link
                key={r.id}
                href={`/reflections/${r.id}`}
                className="block rounded border border-border bg-panel p-3 hover:border-blue-500/40"
              >
                <div className="flex items-center justify-between">
                  <span className="font-medium text-slate-100">{r.overallOutcome}</span>
                  <StatusBadge status={r.deploymentOutcome} />
                </div>
                <p className="mt-1 text-slate-400">{r.summary}</p>
              </Link>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
