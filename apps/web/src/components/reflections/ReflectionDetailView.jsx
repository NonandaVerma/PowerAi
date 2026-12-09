'use client';

import Link from 'next/link';
import { Card, SeverityBadge, StatusBadge } from '@/components/ui/Primitives';

export default function ReflectionDetailView({ report }) {
  if (!report) return null;

  const task = report.engineeringTask;
  const solution = report.solutionProposal;
  const goal = report.improvementGoal;
  const comparisons = report.comparisons || [];
  const findings = report.findings || [];
  const risks = Array.isArray(report.remainingRisks) ? report.remainingRisks : [];
  const recommendations = Array.isArray(report.recommendations) ? report.recommendations : [];
  const limitations = Array.isArray(report.limitations) ? report.limitations : [];

  return (
    <div className="space-y-5">
      <Card
        title={`Reflection Report — ${report.overallOutcome}`}
        subtitle={`Mode: ${report.generationMode} · Confidence: ${Math.round((report.confidence ?? 0) * 100)}% · Created ${new Date(report.createdAt).toLocaleString()}`}
        action={<StatusBadge status={report.status} />}
      >
        <p className="text-xs text-slate-200">{report.summary}</p>

        {/* Five distinct outcome dimensions */}
        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded border border-border bg-panel p-3">
            <div className="text-[10px] font-semibold uppercase text-slate-400">Implementation Outcome</div>
            <div className="mt-1">
              <StatusBadge status={report.implementationOutcome} />
            </div>
          </div>
          <div className="rounded border border-border bg-panel p-3">
            <div className="text-[10px] font-semibold uppercase text-slate-400">Technical Outcome</div>
            <div className="mt-1">
              <StatusBadge status={report.technicalOutcome} />
            </div>
          </div>
          <div className="rounded border border-border bg-panel p-3">
            <div className="text-[10px] font-semibold uppercase text-slate-400">Deployment Outcome</div>
            <div className="mt-1">
              <StatusBadge status={report.deploymentOutcome} />
            </div>
          </div>
          <div className="rounded border border-border bg-panel p-3">
            <div className="text-[10px] font-semibold uppercase text-slate-400">Product Impact Outcome</div>
            <div className="mt-1">
              <StatusBadge status={report.productOutcome} />
            </div>
          </div>
        </div>
      </Card>

      {/* Improvement Traceability Chain */}
      <Card title="Improvement Lifecycle Traceability" subtitle="Database-verified chain from goal through reflection">
        <div className="grid grid-cols-1 gap-2 text-xs md:grid-cols-4">
          <div className="rounded border border-border bg-panel/40 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">Goal &amp; Loop</div>
            <div className="mt-1 font-medium text-slate-100">{goal?.name || 'Project Goal'}</div>
            <div className="mt-0.5 text-[11px] text-slate-400">{report.improvementLoop?.name || 'Manual execution'}</div>
          </div>
          <div className="rounded border border-border bg-panel/40 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">Selected Solution</div>
            <div className="mt-1 font-medium text-slate-100">{solution?.title || '—'}</div>
            <div className="mt-0.5 text-[11px] text-slate-400">{solution?.category || ''}</div>
          </div>
          <div className="rounded border border-border bg-panel/40 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">Coding Execution &amp; Commit</div>
            <div className="mt-1 font-mono text-slate-100">{task?.branchName || 'No branch'}</div>
            <div className="mt-0.5 font-mono text-[11px] text-slate-400">
              Commit: {(task?.resultingCommitSha || 'None').slice(0, 8)} · PRs: {(task?.pullRequests || []).length}
            </div>
          </div>
          <div className="rounded border border-border bg-panel/40 p-2.5">
            <div className="text-[10px] uppercase text-slate-400">Deployment Status</div>
            <div className="mt-1 font-mono text-slate-100">{report.deploymentOutcome}</div>
            <div className="mt-0.5 text-[11px] text-slate-400">
              {report.evidence?.deployment?.environment || 'Environment unconfirmed'}
            </div>
          </div>
        </div>
      </Card>

      {comparisons.length > 0 && (
        <Card title="Metric Comparison Evidence">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] uppercase text-slate-400">
                  <th className="py-2 pr-3">Metric</th>
                  <th className="px-2 py-2">Before</th>
                  <th className="px-2 py-2">After</th>
                  <th className="px-2 py-2">Change</th>
                  <th className="pl-2 py-2">Result</th>
                </tr>
              </thead>
              <tbody>
                {comparisons.map((c) => (
                  <tr key={c.id} className="border-b border-border/60 text-slate-200">
                    <td className="py-2 pr-3 font-mono">{c.metricDefinition?.name || c.metricDefinitionId}</td>
                    <td className="px-2 py-2 font-mono">{c.beforeValue ?? '—'}</td>
                    <td className="px-2 py-2 font-mono">{c.afterValue ?? '—'}</td>
                    <td className="px-2 py-2 font-mono">
                      {c.absoluteChange ?? '—'} ({c.percentageChange ?? '—'}%)
                    </td>
                    <td className="pl-2 py-2">
                      <StatusBadge status={c.comparisonStatus} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {findings.length > 0 && (
        <Card title="Reflection & Regression Findings">
          <div className="space-y-2.5">
            {findings.map((f) => (
              <div key={f.id} className="rounded border border-border bg-panel/40 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-slate-100">{f.title}</span>
                  <div className="flex items-center gap-1.5">
                    <SeverityBadge severity={f.severity} />
                    <StatusBadge status={f.findingType} />
                  </div>
                </div>
                <p className="mt-1 text-slate-300">{f.description}</p>
                {f.recommendation && <p className="mt-1 text-blue-300">Next: {f.recommendation}</p>}
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card title="Remaining Risks">
          {!risks.length ? (
            <p className="text-xs text-slate-500">No residual risks logged.</p>
          ) : (
            <ul className="list-disc space-y-1 pl-4 text-xs text-slate-300">
              {risks.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Evidence Limitations">
          {!limitations.length ? (
            <p className="text-xs text-slate-500">No missing-data limitations reported.</p>
          ) : (
            <ul className="list-disc space-y-1 pl-4 text-xs text-amber-200">
              {limitations.map((l, i) => (
                <li key={i}>{l}</li>
              ))}
            </ul>
          )}
        </Card>
        <Card title="Follow-Up Actions">
          {!recommendations.length ? (
            <p className="text-xs text-slate-500">No further recommendations.</p>
          ) : (
            <ul className="list-disc space-y-1 pl-4 text-xs text-emerald-200">
              {recommendations.map((rec, i) => (
                <li key={i}>{rec}</li>
              ))}
            </ul>
          )}
          <div className="mt-3">
            <Link href="/suggestions" className="text-xs text-blue-400 hover:underline">
              Review follow-up suggestions →
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
}
