'use client';

import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  FileCode2,
  GitBranch,
  GitPullRequest,
  Play,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  UploadCloud,
  XCircle,
} from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, DiffViewer, StatusBadge } from '@/components/ui/Primitives';

export default function TasksPage() {
  const { activeProjectId } = useAuth();
  const [tasks, setTasks] = useState([]);
  const [approvals, setApprovals] = useState([]);
  const [prs, setPrs] = useState([]);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [busyId, setBusyId] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [activeTabByTask, setActiveTabByTask] = useState({});

  async function load() {
    if (!activeProjectId) return;
    const [t, a, p] = await Promise.all([
      api.getTasks(activeProjectId).catch(() => []),
      api.getApprovals().catch(() => []),
      api.getPullRequests(activeProjectId).catch(() => []),
    ]);
    setTasks(t);
    setApprovals(a);
    setPrs(p);
  }

  useEffect(() => {
    load();
  }, [activeProjectId]);

  async function handleCreateTask(e) {
    e.preventDefault();
    setError('');
    try {
      await api.createTask(activeProjectId, { title, description });
      setTitle('');
      setDescription('');
      await load();
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleExecute(taskId) {
    setBusyId(taskId);
    setError('');
    setMessage('');
    try {
      await api.executeTask(activeProjectId, taskId, { maxIterations: 3 });
      await load();
      setMessage('Coding execution completed inside isolated sandbox. Review plan, diff, test results, and security checks.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleRetry(taskId) {
    setBusyId(`retry_${taskId}`);
    setError('');
    setMessage('');
    try {
      await api.retryTask(activeProjectId, taskId, { maxIterations: 3 });
      await load();
      setMessage('Retried coding execution in fresh isolated sandbox.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleDecide(approvalId, decision) {
    setBusyId(approvalId);
    setError('');
    setMessage('');
    try {
      const res = await api.decideApproval(approvalId, { decision });
      await load();
      setMessage(res.message || `Approval ${decision.toLowerCase()}.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  async function handlePublishBranch(taskId) {
    setBusyId(`pub_${taskId}`);
    setError('');
    setMessage('');
    try {
      const res = await api.publishTaskBranch(activeProjectId, taskId);
      await load();
      setMessage(res.publish?.message || 'Approved branch published cleanly to remote repository.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  async function handleOpenPr(taskId) {
    setBusyId(`pr_${taskId}`);
    setError('');
    setMessage('');
    try {
      const pr = await api.createTaskPullRequest(activeProjectId, taskId);
      await load();
      setMessage(`Created Pull Request #${pr.externalPrNumber}: ${pr.prUrl}`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-100">Autonomous Engineering Tasks & Approvals</h1>
        <p className="text-xs text-slate-400">
          Inspect coding execution plans, real source diffs, sandbox test results, security verification, and approve branch publication &amp; PR creation.
        </p>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Create Engineering Task">
          <form onSubmit={handleCreateTask} className="space-y-3">
            <input
              type="text"
              required
              placeholder="Task title (e.g. Replace eval() in auth route)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
            />
            <textarea
              rows={2}
              required
              placeholder="Describe the engineering objective and acceptance criteria..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
            />
            <button
              type="submit"
              disabled={!activeProjectId}
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500"
            >
              <Plus className="h-3.5 w-3.5" /> Create Task
            </button>
          </form>
        </Card>

        <Card title="Pending Human Approvals (Autonomy Level 3 Gate)">
          {!approvals.filter((a) => a.status === 'PENDING').length ? (
            <p className="text-xs text-slate-500">No pending approval checkpoints.</p>
          ) : (
            <div className="space-y-3">
              {approvals
                .filter((a) => a.status === 'PENDING')
                .map((ap) => (
                  <div key={ap.id} className="rounded border border-amber-500/30 bg-panel p-3">
                    <div className="text-xs font-medium text-slate-100">{ap.summary}</div>
                    <div className="mt-1 font-mono text-[11px] text-slate-400">
                      Action: {ap.actionType} · Branch: {ap.payloadPreview?.branchName || ap.task?.branchName || '—'} · Commit:{' '}
                      {(ap.payloadPreview?.resultingCommitSha || ap.task?.resultingCommitSha || '—').slice(0, 8)}
                    </div>
                    {ap.task?.explanation && (
                      <p className="mt-1.5 text-[11px] text-slate-300">{ap.task.explanation}</p>
                    )}
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => handleDecide(ap.id, 'APPROVED')}
                        disabled={busyId === ap.id}
                        className="inline-flex items-center gap-1 rounded bg-emerald-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-emerald-500"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" /> Approve &amp; Open PR
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDecide(ap.id, 'REJECTED')}
                        disabled={busyId === ap.id}
                        className="inline-flex items-center gap-1 rounded border border-rose-500/40 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-300 hover:bg-rose-500/20"
                      >
                        <XCircle className="h-3.5 w-3.5" /> Reject
                      </button>
                    </div>
                  </div>
                ))}
            </div>
          )}
        </Card>
      </div>

      <div className="space-y-4">
        {tasks.map((task) => {
          const tab = activeTabByTask[task.id] || 'diffs';
          const setTab = (next) => setActiveTabByTask((prev) => ({ ...prev, [task.id]: next }));
          const verReport = task.verificationReport || {};
          const plan = task.executionPlan || {};
          const execLogs = Array.isArray(task.executionLogs) ? task.executionLogs : [];
          const remainingRisks = Array.isArray(task.remainingRisks) ? task.remainingRisks : [];
          const canRetry = ['FAILED', 'CANCELLED', 'AWAITING_APPROVAL'].includes(task.status);
          const isApprovedReady = task.status === 'APPROVED';

          return (
            <Card
              key={task.id}
              title={
                <span className="flex flex-wrap items-center gap-2">
                  <span>{task.title}</span>
                  {task.sandboxId && (
                    <span className="rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      {task.sandboxId} · {task.iterationCount || 1} iter
                    </span>
                  )}
                </span>
              }
              subtitle={`Branch: ${task.branchName || 'not created'} · Base: ${(task.baseCommitSha || '—').slice(0, 8)} → Commit: ${(task.resultingCommitSha || '—').slice(0, 8)} · Autonomy Level ${task.autonomyLevel}`}
              action={
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={task.status} />
                  {task.status === 'PENDING' && (
                    <button
                      type="button"
                      onClick={() => handleExecute(task.id)}
                      disabled={!!busyId}
                      className="inline-flex items-center gap-1 rounded bg-cyan-600 px-3 py-1 text-xs font-medium text-white hover:bg-cyan-500 disabled:opacity-50"
                    >
                      <Play className="h-3 w-3" /> {busyId === task.id ? 'Running Sandbox...' : 'Execute in Sandbox'}
                    </button>
                  )}
                  {canRetry && (
                    <button
                      type="button"
                      onClick={() => handleRetry(task.id)}
                      disabled={!!busyId}
                      className="inline-flex items-center gap-1 rounded border border-slate-600 bg-panel px-2.5 py-1 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                    >
                      <RefreshCw className="h-3 w-3" /> {busyId === `retry_${task.id}` ? 'Retrying...' : 'Retry'}
                    </button>
                  )}
                  {isApprovedReady && (
                    <>
                      <button
                        type="button"
                        onClick={() => handlePublishBranch(task.id)}
                        disabled={!!busyId}
                        className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-600/20 px-2.5 py-1 text-xs font-medium text-blue-200 hover:bg-blue-600/30 disabled:opacity-50"
                      >
                        <UploadCloud className="h-3 w-3" /> Publish Branch
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenPr(task.id)}
                        disabled={!!busyId}
                        className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-600/20 px-2.5 py-1 text-xs font-medium text-emerald-200 hover:bg-emerald-600/30 disabled:opacity-50"
                      >
                        <GitPullRequest className="h-3 w-3" /> Open GitHub PR
                      </button>
                    </>
                  )}
                </div>
              }
            >
              <div className="space-y-3 text-xs">
                <p className="text-slate-300">{task.description}</p>

                {task.suggestion && (
                  <div className="rounded border border-border bg-panel/40 px-3 py-2 text-[11px] text-slate-300">
                    <span className="font-semibold text-blue-300">Originating Suggestion:</span> {task.suggestion.problemStatement}
                    {task.solutionProposal && (
                      <>
                        {' · '}
                        <span className="font-semibold text-emerald-300">Selected Solution:</span> {task.solutionProposal.title}
                      </>
                    )}
                  </div>
                )}

                {task.explanation && (
                  <div className="rounded border border-emerald-500/30 bg-emerald-500/5 px-3 py-2 text-slate-200">
                    <span className="font-semibold text-emerald-300">Agent Summary:</span> {task.explanation}
                  </div>
                )}

                {task.errorDetails && (
                  <div className="rounded border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
                    <span className="font-semibold">Execution Error:</span> {task.errorDetails}
                  </div>
                )}

                {/* Sub-tabs per task */}
                <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2 pt-1">
                  {[
                    { id: 'diffs', label: `Diffs & Files (${(task.codeChanges || []).length})`, icon: FileCode2 },
                    { id: 'plan', label: 'Implementation Plan', icon: GitBranch },
                    { id: 'tests', label: `Tests & Security (${(task.testExecutions || []).length})`, icon: ShieldCheck },
                    { id: 'logs', label: `Execution Logs (${execLogs.length})`, icon: Terminal },
                  ].map((item) => {
                    const Icon = item.icon;
                    return (
                      <button
                        type="button"
                        key={item.id}
                        onClick={() => setTab(item.id)}
                        className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium ${
                          tab === item.id ? 'bg-blue-600/25 text-blue-200' : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        <Icon className="h-3 w-3" />
                        {item.label}
                      </button>
                    );
                  })}
                </div>

                {tab === 'diffs' && (
                  <div className="space-y-3">
                    {!(task.codeChanges || []).length ? (
                      <p className="text-slate-500">No code changes persisted yet.</p>
                    ) : (
                      (task.codeChanges || []).map((chg) => (
                        <div key={chg.id}>
                          <div className="mb-1 flex items-center justify-between font-mono text-[11px] text-slate-400">
                            <span>
                              [{chg.changeType}] {chg.filePath}
                            </span>
                            <span>
                              +{chg.additions} / -{chg.deletions}
                            </span>
                          </div>
                          <DiffViewer diffPatch={chg.diffPatch} filePath={chg.filePath} />
                        </div>
                      ))
                    )}
                  </div>
                )}

                {tab === 'plan' && (
                  <div className="space-y-2 rounded border border-border bg-panel/40 p-3">
                    {plan.root_problem && (
                      <p>
                        <span className="font-semibold text-slate-300">Root Problem:</span> {plan.root_problem}
                      </p>
                    )}
                    {plan.intended_approach && (
                      <p>
                        <span className="font-semibold text-slate-300">Approach:</span> {plan.intended_approach}
                      </p>
                    )}
                    {Array.isArray(plan.steps) && plan.steps.length > 0 && (
                      <ol className="list-decimal space-y-1 pl-5 text-slate-300">
                        {plan.steps.map((s, idx) => (
                          <li key={idx}>{s}</li>
                        ))}
                      </ol>
                    )}
                    {plan.rollback_considerations && (
                      <p className="text-[11px] text-slate-400">
                        <span className="font-semibold text-slate-300">Rollback:</span> {plan.rollback_considerations}
                      </p>
                    )}
                  </div>
                )}

                {tab === 'tests' && (
                  <div className="space-y-3">
                    {(task.testExecutions || []).map((te) => (
                      <div key={te.id} className="space-y-1.5 rounded border border-border bg-panel p-3">
                        <div className="flex items-center justify-between">
                          <span className="font-mono text-slate-200">
                            Sandbox Test Run: {te.passedTests}/{te.totalTests} passed ({te.durationMs ?? 0}ms) · Mode:{' '}
                            {te.failureAnalysis?.sandboxMode || 'sandbox'}
                          </span>
                          <StatusBadge status={te.status} />
                        </div>
                        {te.failureAnalysis?.executedWorkdir && (
                          <div className="font-mono text-[10px] text-slate-400">
                            Executed in: {te.failureAnalysis.executedWorkdir}
                          </div>
                        )}
                        {te.failureAnalysis?.rawOutput && (
                          <pre className="max-h-40 overflow-auto rounded border border-border bg-canvas p-2 font-mono text-[10px] text-slate-300">
                            {te.failureAnalysis.rawOutput}
                          </pre>
                        )}
                      </div>
                    ))}

                    <div className="rounded border border-border bg-panel/40 p-3">
                      <div className="flex items-center gap-1.5 font-semibold text-slate-200">
                        {verReport.passed === false ? (
                          <ShieldAlert className="h-3.5 w-3.5 text-rose-400" />
                        ) : (
                          <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                        )}
                        PatchVerifier Security &amp; Integrity Check
                      </div>
                      {(verReport.issues || []).length > 0 && (
                        <ul className="mt-1 list-disc pl-5 text-rose-300">
                          {verReport.issues.map((iss, i) => (
                            <li key={i}>{iss}</li>
                          ))}
                        </ul>
                      )}
                      {(verReport.warnings || []).length > 0 && (
                        <ul className="mt-1 list-disc pl-5 text-amber-300">
                          {verReport.warnings.map((w, i) => (
                            <li key={i}>{w}</li>
                          ))}
                        </ul>
                      )}
                      {remainingRisks.length > 0 && (
                        <div className="mt-2 text-[11px] text-slate-400">
                          <span className="font-semibold text-slate-300">Remaining Risks:</span> {remainingRisks.join(' · ')}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {tab === 'logs' && (
                  <div className="max-h-56 space-y-1.5 overflow-auto rounded border border-border bg-canvas p-3 font-mono text-[11px] text-slate-300">
                    {!execLogs.length ? (
                      <span className="text-slate-500">No execution logs recorded yet.</span>
                    ) : (
                      execLogs.map((entry, idx) => (
                        <div key={idx} className="border-b border-border/40 pb-1">
                          <span className="text-blue-300">[{entry.phase}]</span> {JSON.stringify(entry)}
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      {prs.length > 0 && (
        <Card title="Created Pull Requests">
          <div className="space-y-2 text-xs">
            {prs.map((pr) => (
              <div key={pr.id} className="flex items-center justify-between rounded bg-panel px-3 py-2">
                <a href={pr.prUrl} target="_blank" rel="noreferrer" className="font-mono text-blue-400 hover:underline">
                  #{pr.externalPrNumber} {pr.title}
                </a>
                <StatusBadge status={pr.status} />
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
