'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Code2, Wrench } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, SeverityBadge, StatusBadge } from '@/components/ui/Primitives';

export default function CodeIntelligencePage() {
  const router = useRouter();
  const { activeProjectId } = useAuth();
  const [findings, setFindings] = useState([]);
  const [error, setError] = useState('');

  async function load() {
    if (!activeProjectId) return;
    try {
      const data = await api.getFindings(activeProjectId);
      setFindings(data);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, [activeProjectId]);

  async function convertToTask(finding) {
    try {
      await api.createTask(activeProjectId, {
        title: `Resolve: ${finding.title}`,
        description: `${finding.description}\n\nRecommended resolution: ${finding.recommendedResolution}`,
        findingId: finding.id,
      });
      router.push('/tasks');
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-100">Code Intelligence Findings</h1>
        <p className="text-xs text-slate-400">
          Evidence-backed static analysis, maintainability, complexity, and query findings verified against source files.
        </p>
      </div>
      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {!findings.length ? (
        <EmptyState
          icon={Code2}
          title="No findings recorded yet"
          description="Analyze a repository in Projects or run a Supervisor investigation in AI Agents."
        />
      ) : (
        <div className="space-y-3">
          {findings.map((f) => (
            <Card
              key={f.id}
              title={f.title}
              subtitle={`${f.sourceModule} · ${f.affectedFile || 'Project-wide'}${f.startLine ? `:${f.startLine}` : ''} · Confidence ${Math.round((f.confidenceScore || 0) * 100)}% (${f.certaintyLevel})`}
              action={
                <div className="flex items-center gap-2">
                  <SeverityBadge severity={f.severity} />
                  <StatusBadge status={f.status} />
                </div>
              }
            >
              <p className="text-xs text-slate-300">{f.description}</p>
              <p className="mt-2 text-xs text-slate-400">
                <span className="font-semibold text-slate-300">Technical Explanation:</span> {f.technicalExplanation}
              </p>
              <p className="mt-1 text-xs text-emerald-300/90">
                <span className="font-semibold">Recommended Resolution:</span> {f.recommendedResolution}
              </p>
              {f.evidence?.verified_snippet && (
                <pre className="mt-3 overflow-x-auto rounded border border-border bg-canvas p-2.5 font-mono text-[11px] text-slate-300">
                  {f.evidence.verified_snippet}
                </pre>
              )}
              <div className="mt-3 flex justify-end">
                <button
                  onClick={() => convertToTask(f)}
                  className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
                >
                  <Wrench className="h-3.5 w-3.5" /> Create Engineering Task
                </button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
