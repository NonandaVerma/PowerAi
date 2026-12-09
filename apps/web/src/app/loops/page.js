'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { Activity, Archive, Clock, ExternalLink, Pause, Play, Plus, Repeat } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatCard, StatusBadge } from '@/components/ui/Primitives';

const SOURCE_OPTIONS = ['SENTRY', 'POSTHOG', 'PROMETHEUS', 'GITHUB', 'VERCEL'];
const CADENCE_OPTIONS = [
  { value: '15m', label: 'Every 15 minutes' },
  { value: '30m', label: 'Every 30 minutes' },
  { value: '1h', label: 'Hourly' },
  { value: '6h', label: 'Every 6 hours' },
  { value: '24h', label: 'Daily' },
];

export default function ImprovementLoopsPage() {
  const { activeOrgId, activeProjectId, projects, liveEvents } = useAuth();
  const [data, setData] = useState({ loops: [], summary: {} });
  const [goals, setGoals] = useState([]);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [projectFilter, setProjectFilter] = useState('ALL');
  const [showWizard, setShowWizard] = useState(false);

  // Wizard state
  const [wizardProjectId, setWizardProjectId] = useState('');
  const [goalMode, setGoalMode] = useState('NEW');
  const [selectedGoalId, setSelectedGoalId] = useState('');
  const [goalName, setGoalName] = useState('Reduce API Latency & Runtime Errors');
  const [goalCategory, setGoalCategory] = useState('LATENCY');
  const [goalMetric, setGoalMetric] = useState('api_latency');
  const [goalTarget, setGoalTarget] = useState('300');
  const [loopName, setLoopName] = useState('Continuous Checkout Improvement Loop');
  const [loopDesc, setLoopDesc] = useState('');
  const [cadence, setCadence] = useState('15m');
  const [enabledSources, setEnabledSources] = useState(['SENTRY', 'PROMETHEUS']);
  const [maxExecPerDay, setMaxExecPerDay] = useState('12');
  const [allowSandboxCoding, setAllowSandboxCoding] = useState(true);
  const [requireApproval, setRequireApproval] = useState(true);
  const [activateImmediately, setActivateImmediately] = useState(true);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  async function load() {
    setLoading(true);
    try {
      const res = await api.getOrgLoops();
      setData(res || { loops: [], summary: {} });
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (activeOrgId) load();
  }, [activeOrgId]);

  useEffect(() => {
    if (activeProjectId && !wizardProjectId) {
      setWizardProjectId(activeProjectId);
    }
  }, [activeProjectId, wizardProjectId]);

  useEffect(() => {
    if (!wizardProjectId) return;
    api.getGoals(wizardProjectId).then((g) => setGoals(g || [])).catch(() => setGoals([]));
  }, [wizardProjectId]);

  // Refresh cleanly when live loop events arrive
  useEffect(() => {
    if (liveEvents?.length > 0) {
      const top = liveEvents[0]?.event;
      if (top && (top.includes('LOOP') || top.includes('loop.') || top.includes('APPROVAL'))) {
        load();
      }
    }
  }, [liveEvents]);

  const filteredLoops = useMemo(() => {
    return (data.loops || []).filter((loop) => {
      if (projectFilter !== 'ALL' && loop.projectId !== projectFilter) return false;
      if (statusFilter === 'ACTIVE') return !['DRAFT', 'PAUSED', 'FAILED', 'ARCHIVED'].includes(loop.status);
      if (statusFilter !== 'ALL' && loop.status !== statusFilter) return false;
      return true;
    });
  }, [data.loops, statusFilter, projectFilter]);

  function toggleSource(src) {
    setEnabledSources((prev) =>
      prev.includes(src) ? prev.filter((s) => s !== src) : [...prev, src]
    );
  }

  async function handleCreateLoop(e) {
    e.preventDefault();
    setError('');
    setMessage('');
    const targetProj = wizardProjectId || activeProjectId;
    if (!targetProj) {
      setError('Select or create a project first.');
      return;
    }

    try {
      let goalId = selectedGoalId;
      if (goalMode === 'NEW' || !goalId) {
        const createdGoal = await api.createGoal(targetProj, {
          name: goalName,
          category: goalCategory,
          objective: `Maintain ${goalMetric} target <= ${goalTarget}`,
          metricName: goalMetric,
          direction: 'LOWER_IS_BETTER',
          successMetrics: [{ metric: goalMetric, target: Number(goalTarget) || 300 }],
          baselineValues: {},
          targetValues: { [goalMetric]: Number(goalTarget) || 300 },
        });
        goalId = createdGoal.id;
      }

      const createdLoop = await api.createLoop(targetProj, {
        goalId,
        name: loopName,
        description: loopDesc || undefined,
        scheduleCron: cadence,
        scheduleEnabled: true,
        monitoringConfig: { metricName: goalMetric, enabledSources },
        executionPolicy: {
          allowAutoSolutionExplore: true,
          allowSandboxCoding,
          requireSolutionSelection: true,
        },
        approvalPolicy: {
          requireHumanApprovalForPr: requireApproval,
          autoMerge: false,
          autoDeploy: false,
        },
        budgetConfig: {
          maxExecutionsPerDay: Number(maxExecPerDay) || 12,
        },
        activateImmediately,
      });

      setShowWizard(false);
      await load();
      setMessage(`Improvement Loop "${createdLoop.name}" created (${createdLoop.status}).`);
    } catch (err) {
      setError(err.message);
    }
  }

  const summary = data.summary || {};

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Continuous Improvement Orchestrator</h1>
          <p className="text-xs text-slate-400">
            Durable Temporal improvement loops coordinating Observation → Detection → Suggestions → Solutions → Sandbox Coding → Approval → Reflection.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/approvals"
            className="inline-flex items-center gap-1.5 rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs font-medium text-amber-300"
          >
            Pending Approvals ({summary.pendingApprovals ?? 0})
          </Link>
          <button
            onClick={() => setShowWizard((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500"
          >
            <Plus className="h-3.5 w-3.5" /> {showWizard ? 'Close Wizard' : 'Create & Configure Loop'}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-5">
        <StatCard label="Active Loops" value={summary.active ?? 0} tone="success" />
        <StatCard label="Paused Loops" value={summary.paused ?? 0} tone="warning" />
        <StatCard label="Failed Loops" value={summary.failed ?? 0} tone="danger" />
        <StatCard label="Archived" value={summary.archived ?? 0} />
        <StatCard label="Pending Approvals" value={summary.pendingApprovals ?? 0} tone="warning" />
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      {showWizard && (
        <Card
          title="Guided Loop Configuration"
          subtitle="Connect a project goal, observation sources, Temporal schedule, daily budget, and human approval guardrails."
        >
          <form onSubmit={handleCreateLoop} className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">1. Project</label>
                <select
                  required
                  value={wizardProjectId}
                  onChange={(e) => setWizardProjectId(e.target.value)}
                  className="w-full rounded border border-border bg-panel px-3 py-2 text-slate-100"
                >
                  <option value="">Select Project</option>
                  {(projects || []).map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">2. Loop Name</label>
                <input
                  type="text"
                  required
                  value={loopName}
                  onChange={(e) => setLoopName(e.target.value)}
                  className="w-full rounded border border-border bg-panel px-3 py-2 text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-slate-400">3. Schedule Cadence</label>
                <select
                  value={cadence}
                  onChange={(e) => setCadence(e.target.value)}
                  className="w-full rounded border border-border bg-panel px-3 py-2 text-slate-100"
                >
                  {CADENCE_OPTIONS.map((c) => (
                    <option key={c.value} value={c.value}>{c.label}</option>
                  ))}
                </select>
              </div>
            </div>

            <div className="rounded border border-border bg-panel p-3.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="font-medium text-slate-200">4. Improvement Goal</span>
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => setGoalMode('NEW')}
                    className={`rounded px-2 py-0.5 text-[11px] ${goalMode === 'NEW' ? 'bg-blue-600 text-white' : 'bg-surface text-slate-400'}`}
                  >
                    New Goal
                  </button>
                  {goals.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setGoalMode('EXISTING')}
                      className={`rounded px-2 py-0.5 text-[11px] ${goalMode === 'EXISTING' ? 'bg-blue-600 text-white' : 'bg-surface text-slate-400'}`}
                    >
                      Existing ({goals.length})
                    </button>
                  )}
                </div>
              </div>

              {goalMode === 'EXISTING' && goals.length > 0 ? (
                <select
                  value={selectedGoalId}
                  onChange={(e) => setSelectedGoalId(e.target.value)}
                  className="w-full rounded border border-border bg-surface px-3 py-2 text-slate-100"
                >
                  {goals.map((g) => (
                    <option key={g.id} value={g.id}>{g.name} ({g.category})</option>
                  ))}
                </select>
              ) : (
                <div className="grid grid-cols-1 gap-2 md:grid-cols-4">
                  <input
                    type="text"
                    required
                    value={goalName}
                    onChange={(e) => setGoalName(e.target.value)}
                    placeholder="Goal name"
                    className="rounded border border-border bg-surface px-3 py-2 text-slate-100 md:col-span-2"
                  />
                  <select
                    value={goalCategory}
                    onChange={(e) => setGoalCategory(e.target.value)}
                    className="rounded border border-border bg-surface px-3 py-2 text-slate-100"
                  >
                    <option value="LATENCY">LATENCY</option>
                    <option value="ERROR_RATE">ERROR_RATE</option>
                    <option value="RELIABILITY">RELIABILITY</option>
                    <option value="CONVERSION">CONVERSION</option>
                    <option value="SECURITY">SECURITY</option>
                    <option value="TEST_COVERAGE">TEST_COVERAGE</option>
                  </select>
                  <div className="flex gap-1.5">
                    <input
                      type="text"
                      value={goalMetric}
                      onChange={(e) => setGoalMetric(e.target.value)}
                      placeholder="Metric"
                      className="w-2/3 rounded border border-border bg-surface px-2.5 py-2 font-mono text-slate-100"
                    />
                    <input
                      type="number"
                      value={goalTarget}
                      onChange={(e) => setGoalTarget(e.target.value)}
                      placeholder="Target"
                      className="w-1/3 rounded border border-border bg-surface px-2.5 py-2 font-mono text-slate-100"
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div className="rounded border border-border bg-panel p-3">
                <div className="mb-2 font-medium text-slate-200">5. Observation Sources</div>
                <div className="flex flex-wrap gap-2">
                  {SOURCE_OPTIONS.map((src) => (
                    <button
                      type="button"
                      key={src}
                      onClick={() => toggleSource(src)}
                      className={`rounded border px-2.5 py-1 font-mono text-[11px] ${
                        enabledSources.includes(src)
                          ? 'border-blue-500/50 bg-blue-500/15 text-blue-300'
                          : 'border-border bg-surface text-slate-400'
                      }`}
                    >
                      {src}
                    </button>
                  ))}
                </div>
              </div>

              <div className="rounded border border-border bg-panel p-3 space-y-2">
                <div className="font-medium text-slate-200">6. Guardrails & Daily Budget</div>
                <div className="flex items-center gap-3">
                  <label className="text-slate-400">Max Executions/Day:</label>
                  <input
                    type="number"
                    min="1"
                    max="100"
                    value={maxExecPerDay}
                    onChange={(e) => setMaxExecPerDay(e.target.value)}
                    className="w-20 rounded border border-border bg-surface px-2 py-1 font-mono text-slate-100"
                  />
                </div>
                <label className="flex items-center gap-2 text-slate-300">
                  <input type="checkbox" checked={allowSandboxCoding} onChange={(e) => setAllowSandboxCoding(e.target.checked)} />
                  Allow isolated Docker sandbox coding
                </label>
                <label className="flex items-center gap-2 text-slate-300">
                  <input type="checkbox" checked={requireApproval} onChange={(e) => setRequireApproval(e.target.checked)} />
                  Require human approval before branch publish / PR creation (enforced)
                </label>
                <label className="flex items-center gap-2 text-slate-300">
                  <input type="checkbox" checked={activateImmediately} onChange={(e) => setActivateImmediately(e.target.checked)} />
                  Activate durable Temporal workflow immediately
                </label>
              </div>
            </div>

            <button
              type="submit"
              className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500"
            >
              <Repeat className="h-3.5 w-3.5" /> Save & Launch Improvement Loop
            </button>
          </form>
        </Card>
      )}

      <Card
        title="Improvement Loops"
        subtitle="Filter by lifecycle status or project."
        action={
          <div className="flex flex-wrap gap-2">
            <select
              value={projectFilter}
              onChange={(e) => setProjectFilter(e.target.value)}
              className="rounded border border-border bg-panel px-2.5 py-1 text-xs text-slate-200"
            >
              <option value="ALL">All Projects</option>
              {(projects || []).map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
            {['ALL', 'ACTIVE', 'PAUSED', 'FAILED', 'ARCHIVED'].map((st) => (
              <button
                key={st}
                onClick={() => setStatusFilter(st)}
                className={`rounded border px-2.5 py-1 text-[11px] font-medium ${
                  statusFilter === st
                    ? 'border-blue-500/50 bg-blue-500/15 text-blue-300'
                    : 'border-border bg-panel text-slate-400'
                }`}
              >
                {st}
              </button>
            ))}
          </div>
        }
      >
        {loading ? (
          <p className="text-xs text-slate-400">Loading improvement loops...</p>
        ) : !filteredLoops.length ? (
          <EmptyState
            icon={Repeat}
            title="No improvement loops match your filters"
            description="Launch a persistent improvement loop to continuously observe telemetry, explore solutions, code safely, and evaluate post-change impact."
          />
        ) : (
          <div className="space-y-3">
            {filteredLoops.map((loop) => {
              const latestExec = loop.executions?.[0] || null;
              return (
                <div key={loop.id} className="rounded-md border border-border bg-panel p-4 text-xs">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/loops/${loop.id}?projectId=${loop.projectId}`} className="text-sm font-semibold text-slate-100 hover:text-blue-400">
                          {loop.name}
                        </Link>
                        <StatusBadge status={loop.status} />
                        <StatusBadge status={loop.healthStatus || 'HEALTHY'} />
                      </div>
                      <p className="mt-1 text-slate-400">
                        Project: <span className="text-slate-200">{loop.project?.name || loop.projectId}</span> · Goal:{' '}
                        <span className="text-slate-200">{loop.goal?.name || 'Goal'}</span>
                      </p>
                      <div className="mt-1.5 flex flex-wrap gap-4 font-mono text-[11px] text-slate-500">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3" /> Cadence: {loop.scheduleCron} ({loop.scheduleEnabled === false ? 'SCHEDULE_PAUSED' : 'ENABLED'})
                        </span>
                        <span>
                          Next Scheduled: {loop.nextScheduledAt && loop.scheduleEnabled !== false ? new Date(loop.nextScheduledAt).toLocaleString() : 'Disabled'}
                        </span>
                        <span>
                          Budget Today: {loop.budgetUsage?.executionsToday ?? 0}/{loop.budgetConfig?.maxExecutionsPerDay ?? 12} runs
                        </span>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {latestExec && (
                        <Link
                          href={`/loops/executions/${latestExec.id}`}
                          className="inline-flex items-center gap-1 rounded border border-cyan-500/40 bg-cyan-500/10 px-2.5 py-1 text-[11px] text-cyan-300"
                        >
                          <Activity className="h-3 w-3" /> Last Run: {latestExec.currentStage || latestExec.status}
                        </Link>
                      )}
                      {loop.status !== 'ARCHIVED' && (
                        <button
                          onClick={async () => {
                            try {
                              const res = await api.runLoopExecution(loop.projectId, loop.id, {});
                              await load();
                              setMessage(`Started execution ${res.execution.id.slice(0, 8)} on "${loop.name}".`);
                            } catch (err) {
                              setError(err.message);
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded border border-blue-500/40 bg-blue-500/10 px-2.5 py-1 text-[11px] text-blue-300"
                        >
                          <Play className="h-3 w-3" /> Run Cycle
                        </button>
                      )}
                      {loop.status === 'PAUSED' ? (
                        <button
                          onClick={async () => {
                            await api.resumeLoop(loop.projectId, loop.id);
                            await load();
                          }}
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300"
                        >
                          <Play className="h-3 w-3" /> Resume
                        </button>
                      ) : loop.status !== 'ARCHIVED' ? (
                        <button
                          onClick={async () => {
                            await api.pauseLoop(loop.projectId, loop.id);
                            await load();
                          }}
                          className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/10 px-2.5 py-1 text-[11px] text-amber-300"
                        >
                          <Pause className="h-3 w-3" /> Pause
                        </button>
                      ) : null}
                      <Link
                        href={`/loops/${loop.id}?projectId=${loop.projectId}`}
                        className="inline-flex items-center gap-1 rounded border border-border bg-surface px-2.5 py-1 text-[11px] text-slate-200"
                      >
                        Manage <ExternalLink className="h-2.5 w-2.5" />
                      </Link>
                      {loop.status !== 'ARCHIVED' && (
                        <button
                          onClick={async () => {
                            if (window.confirm(`Archive loop "${loop.name}" permanently?`)) {
                              await api.archiveLoop(loop.projectId, loop.id);
                              await load();
                            }
                          }}
                          title="Archive loop"
                          className="rounded border border-border bg-surface p-1 text-slate-400 hover:text-rose-400"
                        >
                          <Archive className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
