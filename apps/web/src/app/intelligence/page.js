'use client';

import { useEffect, useState } from 'react';
import { Boxes, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState } from '@/components/ui/Primitives';
import { KnowledgeGraphView } from '@/components/workspace/KnowledgeGraphView';

export default function IntelligencePage() {
  const { activeProjectId } = useAuth();
  const [profile, setProfile] = useState(null);
  const [graph, setGraph] = useState({ nodes: [], edges: [] });
  const [error, setError] = useState('');

  async function loadIntelligence() {
    if (!activeProjectId) return;
    setError('');
    try {
      const [p, g] = await Promise.all([
        api.getProfile(activeProjectId),
        api.getKnowledgeGraph(activeProjectId),
      ]);
      setProfile(p);
      setGraph(g);
    } catch (err) {
      setProfile(null);
      setError(err.message);
    }
  }

  useEffect(() => {
    loadIntelligence();
  }, [activeProjectId]);

  if (!activeProjectId) {
    return <EmptyState icon={Boxes} title="Select a project" description="Choose or create a project first." />;
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Application Intelligence & Knowledge Graph</h1>
          <p className="text-xs text-slate-400">
            Structural code discovery, tech stack profile, API routes, data models, and component relationships.
          </p>
        </div>
        <button
          onClick={loadIntelligence}
          className="inline-flex items-center gap-1.5 rounded border border-border bg-surface px-3 py-1.5 text-xs hover:bg-panel"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Reload
        </button>
      </div>

      {error && !profile ? (
        <EmptyState
          icon={Boxes}
          title="No Application Intelligence Profile yet"
          description={error}
        />
      ) : profile ? (
        <>
          <Card title={`${profile.architectureType}`} subtitle={`Commit ${profile.commitSha || 'HEAD'} · Analyzed ${new Date(profile.analyzedAt).toLocaleString()}`}>
            <p className="text-xs leading-relaxed text-slate-300">{profile.architectureSummary}</p>
            <div className="mt-4 flex flex-wrap gap-2">
              {(profile.frameworks || []).map((fw) => (
                <span key={fw} className="rounded border border-blue-500/30 bg-blue-500/10 px-2.5 py-0.5 font-mono text-[11px] text-blue-300">
                  {fw}
                </span>
              ))}
              {Object.entries(profile.languages || {}).map(([lang, count]) => (
                <span key={lang} className="rounded border border-border bg-panel px-2.5 py-0.5 font-mono text-[11px] text-slate-300">
                  {lang}: {count}
                </span>
              ))}
            </div>
          </Card>

          <Card title="Application Knowledge Graph" subtitle={`${graph.nodes?.length || 0} components · ${graph.edges?.length || 0} verified relationships`}>
            <KnowledgeGraphView nodes={graph.nodes} edges={graph.edges} />
          </Card>

          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Card title="Discovered API Routes" subtitle={`${profile.apiRoutes?.length || 0} endpoints`}>
              <div className="max-h-60 space-y-1.5 overflow-y-auto font-mono text-xs">
                {(profile.apiRoutes || []).map((r, i) => (
                  <div key={i} className="flex items-center justify-between rounded bg-panel px-2.5 py-1.5">
                    <span className="text-cyan-300">
                      {r.method} {r.path}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {r.file}:{r.line}
                    </span>
                  </div>
                ))}
              </div>
            </Card>

            <Card title="Database Entities & External Services">
              <div className="space-y-3">
                <div className="space-y-1.5 font-mono text-xs">
                  {(profile.databaseEntities || []).map((db, i) => (
                    <div key={i} className="flex items-center justify-between rounded bg-panel px-2.5 py-1.5">
                      <span className="text-emerald-300">{db.name}</span>
                      <span className="text-[11px] text-slate-500">{db.orm} · {db.source}</span>
                    </div>
                  ))}
                </div>
                {profile.externalServices?.length > 0 && (
                  <div className="border-t border-border pt-2">
                    <div className="mb-1.5 text-[11px] uppercase tracking-wider text-slate-400">External Services</div>
                    <div className="flex flex-wrap gap-1.5">
                      {profile.externalServices.map((s) => (
                        <span key={s} className="rounded border border-border bg-panel px-2 py-0.5 font-mono text-[11px]">
                          {s}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </Card>
          </div>
        </>
      ) : null}
    </div>
  );
}
