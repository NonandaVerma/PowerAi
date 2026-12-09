'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Inbox, ShieldAlert, XCircle } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatusBadge } from '@/components/ui/Primitives';

export default function ApprovalsInboxPage() {
  const { activeOrgId } = useAuth();
  const [approvals, setApprovals] = useState([]);
  const [notes, setNotes] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function load() {
    setLoading(true);
    try {
      const list = await api.getApprovals();
      setApprovals(list || []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (activeOrgId) load();
  }, [activeOrgId]);

  async function handleDecide(approvalId, decision) {
    setError('');
    setMessage('');
    try {
      const res = await api.decideApproval(approvalId, {
        decision,
        note: notes[approvalId] || '',
      });
      await load();
      setMessage(
        res?.message ||
          `Approval decision ${decision} recorded.${res?.pullRequest ? ` Opened PR #${res.pullRequest.externalPrNumber}.` : ''}`
      );
    } catch (err) {
      setError(err.message);
    }
  }

  const pending = approvals.filter((a) => a.status === 'PENDING');
  const history = approvals.filter((a) => a.status !== 'PENDING');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-100">Human Approval Inbox</h1>
        <p className="text-xs text-slate-400">
          Privileged engineering actions (branch publishing and PR creation) require explicit human authorization.
        </p>
      </div>

      <div className="flex items-start gap-2 rounded border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-400" />
        <span>
          Approving a request immediately signals any paused Temporal improvement workflow and authorizes branch publication or PR creation where configured.
        </span>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      <Card title={`Pending Approval Requests (${pending.length})`} subtitle="Review sandbox commit SHAs, branch targets, explanations, and remaining risks before deciding.">
        {loading ? (
          <p className="text-xs text-slate-400">Loading approval queue...</p>
        ) : !pending.length ? (
          <EmptyState
            icon={Inbox}
            title="No pending approvals"
            description="When autonomous coding tasks pass validation and await publishing, approval requests will appear here."
          />
        ) : (
          <div className="space-y-4">
            {pending.map((item) => (
              <div key={item.id} className="rounded-md border border-amber-500/30 bg-panel p-4 text-xs">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2 font-semibold text-slate-100">
                      <span>{item.task?.title || item.summary}</span>
                      <StatusBadge status={item.actionType} />
                    </div>
                    <div className="mt-1 font-mono text-[11px] text-slate-400">
                      Project: {item.project?.name || item.projectId} · Branch: {item.task?.branchName || 'Pending'} · Commit:{' '}
                      {item.task?.resultingCommitSha || 'None'}
                    </div>
                  </div>
                  <StatusBadge status={item.status} />
                </div>

                {item.task?.explanation && <p className="mt-2 text-slate-300">{item.task.explanation}</p>}
                {Array.isArray(item.task?.remainingRisks) && item.task.remainingRisks.length > 0 && (
                  <div className="mt-2 rounded border border-rose-500/30 bg-rose-500/5 p-2 text-[11px] text-rose-300">
                    Remaining Risks: {item.task.remainingRisks.join('; ')}
                  </div>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-border pt-3">
                  <input
                    type="text"
                    value={notes[item.id] || ''}
                    onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                    placeholder="Decision rationale / review note"
                    className="min-w-64 flex-1 rounded border border-border bg-surface px-3 py-1.5 text-slate-100"
                  />
                  <button
                    onClick={() => handleDecide(item.id, 'APPROVED')}
                    className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3.5 py-1.5 font-medium text-white hover:bg-emerald-500"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> Approve
                  </button>
                  <button
                    onClick={() => handleDecide(item.id, 'REJECTED')}
                    className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/15 px-3.5 py-1.5 font-medium text-rose-300 hover:bg-rose-500/25"
                  >
                    <XCircle className="h-3.5 w-3.5" /> Reject
                  </button>
                  {item.taskId && (
                    <Link href="/tasks" className="ml-auto text-[11px] text-blue-400 hover:underline">
                      Inspect Diff in Tasks →
                    </Link>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </Card>

      <Card title="Approval Audit History">
        {!history.length ? (
          <p className="text-xs text-slate-500">No historical approval decisions yet.</p>
        ) : (
          <div className="space-y-2">
            {history.map((h) => (
              <div key={h.id} className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-panel p-3 text-xs">
                <div>
                  <span className="font-medium text-slate-100">{h.task?.title || h.summary}</span>
                  <div className="font-mono text-[11px] text-slate-500">
                    {h.project?.name || h.projectId} · Decided: {h.decidedAt ? new Date(h.decidedAt).toLocaleString() : '—'}
                    {h.decisionNote ? ` · Note: ${h.decisionNote}` : ''}
                  </div>
                </div>
                <StatusBadge status={h.status} />
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
