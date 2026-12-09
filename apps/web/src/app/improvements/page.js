'use client';

import { useEffect, useState } from 'react';
import { TrendingUp } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatusBadge } from '@/components/ui/Primitives';

export default function ImprovementsPage() {
  const { activeProjectId } = useAuth();
  const [cycles, setCycles] = useState([]);

  useEffect(() => {
    if (!activeProjectId) return;
    api.getImprovements(activeProjectId).then(setCycles).catch(() => setCycles([]));
  }, [activeProjectId]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-100">Improvement & Reflection Engine</h1>
        <p className="text-xs text-slate-400">
          Closed-loop post-deployment evaluation comparing baseline metrics against post-change measurements.
        </p>
      </div>

      {!cycles.length ? (
        <EmptyState
          icon={TrendingUp}
          title="No improvement cycles recorded yet"
          description="Improvement cycles track baseline vs. post-deployment metrics after approved engineering tasks are shipped."
        />
      ) : (
        <div className="space-y-3">
          {cycles.map((c) => (
            <Card
              key={c.id}
              title={c.originalProblem}
              subtitle={`Deployment Ref: ${c.deploymentRef || 'Pending'} · Confidence ${c.confidenceLevel ? `${Math.round(c.confidenceLevel * 100)}%` : '—'}`}
              action={<StatusBadge status={c.outcome} />}
            >
              <p className="text-xs text-slate-300">{c.proposedSolution}</p>
              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-2">
                <pre className="rounded border border-border bg-canvas p-2.5 font-mono text-[11px] text-slate-400">
                  Baseline: {JSON.stringify(c.baselineMetrics, null, 2)}
                </pre>
                <pre className="rounded border border-border bg-canvas p-2.5 font-mono text-[11px] text-emerald-300">
                  Post-Deploy: {c.postDeployMetrics ? JSON.stringify(c.postDeployMetrics, null, 2) : 'Awaiting measurement'}
                </pre>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
