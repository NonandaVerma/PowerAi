'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowRight, FolderGit2, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatCard, StatusBadge } from '@/components/ui/Primitives';

export default function OverviewPage() {
  const { activeOrgId, liveEvents } = useAuth();
  const [overview, setOverview] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  async function loadOverview() {
    setLoading(true);
    setError('');
    try {
      const data = await api.getOverview();
      setOverview(data);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (activeOrgId) loadOverview();
  }, [activeOrgId]);

  const summary = overview?.summary || {};

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Command Center Overview</h1>
          <p className="text-xs text-slate-400">
            Connect → Understand → Observe → Analyze → Plan → Build → Test → Review → Improve → Learn
          </p>
        </div>
        <button
          onClick={loadOverview}
          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-surface px-3 py-1.5 text-xs text-slate-200 hover:bg-panel"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>
      )}

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 lg:grid-cols-6">
        <StatCard label="Connected Projects" value={summary.connectedProjects ?? 0} tone="info" />
        <StatCard label="Active Issues" value={summary.activeEngineeringIssues ?? 0} tone="warning" />
        <StatCard label="Critical Security" value={summary.criticalSecurityFindings ?? 0} tone="danger" />
        <StatCard label="Pending Approvals" value={summary.pendingApprovals ?? 0} tone="warning" />
        <StatCard label="Open Pull Requests" value={summary.openPullRequests ?? 0} tone="info" />
        <StatCard
          label="Improvement Rate"
          value={summary.improvementSuccessRate !== null && summary.improvementSuccessRate !== undefined ? `${summary.improvementSuccessRate}%` : '—'}
          hint="Evaluated cycles"
          tone="success"
        />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card
          title="Connected Applications"
          subtitle="Active project workspaces and repository sync state"
          className="lg:col-span-2"
          action={
            <Link href="/projects" className="inline-flex items-center gap-1 text-xs text-blue-400 hover:underline">
              Manage <ArrowRight className="h-3 w-3" />
            </Link>
          }
        >
          {!overview?.projects?.length ? (
            <EmptyState
              icon={FolderGit2}
              title="No projects connected yet"
              description="Create a project and link a GitHub or local repository to generate an Application Intelligence Profile."
              action={
                <Link
                  href="/projects"
                  className="rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500"
                >
                  Create First Project
                </Link>
              }
            />
          ) : (
            <div className="divide-y divide-border">
              {overview.projects.map((p) => (
                <div key={p.id} className="flex items-center justify-between py-3">
                  <div>
                    <div className="text-sm font-medium text-slate-100">{p.name}</div>
                    <div className="mt-0.5 font-mono text-[11px] text-slate-400">
                      {p.repositories?.[0]?.fullName || 'No repository linked'} · Autonomy Level {p.autonomyLevel}
                    </div>
                  </div>
                  <div className="flex items-center gap-3">
                    {p.healthScore !== null && p.healthScore !== undefined && (
                      <span className="font-mono text-xs text-emerald-400">Health {p.healthScore}</span>
                    )}
                    <StatusBadge status={p.repositories?.[0]?.syncStatus || p.status} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title="Live Event Stream" subtitle="Real-time orchestration & lifecycle events">
          {!liveEvents.length && !overview?.recentSessions?.length ? (
            <p className="text-xs text-slate-500">
              No recent agent sessions or live events recorded in this workspace yet.
            </p>
          ) : (
            <div className="space-y-2.5">
              {liveEvents.slice(0, 5).map((ev, i) => (
                <div key={i} className="rounded border border-border bg-panel p-2.5 text-xs">
                  <div className="flex items-center justify-between font-mono text-[11px] text-cyan-400">
                    <span>{ev.event}</span>
                    <span className="text-slate-500">{ev.timestamp?.slice(11, 19)}</span>
                  </div>
                  {ev.payload?.summary && <p className="mt-1 text-slate-300">{ev.payload.summary}</p>}
                </div>
              ))}
              {overview?.recentSessions?.slice(0, 5).map((s) => (
                <div key={s.id} className="rounded border border-border bg-panel/60 p-2.5 text-xs">
                  <div className="flex items-center justify-between">
                    <span className="truncate font-medium text-slate-200">{s.goal}</span>
                    <StatusBadge status={s.status} />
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
