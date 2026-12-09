'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Brain, Database, GitFork, RefreshCw, Search } from 'lucide-react';
import { api } from '@/lib/api-client';
import { Card, StatCard, StatusBadge } from '@/components/ui/Primitives';

function renderMemorySummary(m) {
  if (m?.content && typeof m.content === 'object') {
    if (typeof m.content.summary === 'string') return m.content.summary;
    const entries = Object.entries(m.content)
      .slice(0, 4)
      .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
      .join(' · ');
    return entries || m.memoryType;
  }
  return m?.memoryType || '';
}

export default function ProjectKnowledgeOverviewPage() {
  const params = useParams();
  const projectId = params?.projectId;
  const [overview, setOverview] = useState(null);
  const [recentMemories, setRecentMemories] = useState([]);
  const [contextQuery, setContextQuery] = useState('');
  const [contextPreview, setContextPreview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [indexing, setIndexing] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError('');
    try {
      const [data, memData] = await Promise.all([
        api.getKnowledgeOverview(projectId),
        api.getEngineeringMemory(projectId, 'limit=8').catch(() => ({ items: [] })),
      ]);
      setOverview(data);
      setRecentMemories(Array.isArray(memData?.items) ? memData.items : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    load();
  }, [load]);

  async function handleIndex(mode) {
    setIndexing(true);
    setError('');
    setMessage('');
    try {
      const res = await api.triggerKnowledgeIndex(projectId, { mode });
      setMessage(
        `Indexing complete (${res.snapshot?.mode || mode}): ${res.snapshot?.entitiesCount || 0} entities, ${res.snapshot?.relationshipsCount || 0} relationships (${res.snapshot?.filesIndexed || 0} files indexed).`
      );
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setIndexing(false);
    }
  }

  async function handleTestContext(e) {
    e.preventDefault();
    setError('');
    try {
      const qs = new URLSearchParams();
      if (contextQuery.trim()) qs.set('q', contextQuery.trim());
      const ctx = await api.getEngineeringContext(projectId, qs.toString());
      setContextPreview(ctx);
    } catch (err) {
      setError(err.message);
    }
  }

  const byEntityTypeEntries = Object.entries(overview?.counts?.byEntityType || {});
  const byMemoryCategoryEntries = Object.entries(overview?.counts?.byMemoryCategory || {});

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Link href="/projects" className="hover:text-slate-200">
              Projects
            </Link>
            <span>/</span>
            <span className="text-slate-200">Knowledge & Engineering Memory</span>
          </div>
          <h1 className="mt-1 text-lg font-semibold text-slate-100">
            Persistent Knowledge Graph & Long-Term Engineering Memory
          </h1>
          <p className="text-xs text-slate-400">
            Deduplicated codebase structure, relationships, architectural decisions, past executions, and bounded retrieval context.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link
            href={`/projects/${projectId}/knowledge/graph`}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-panel px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <GitFork className="h-3.5 w-3.5 text-blue-400" /> Explore Graph
          </Link>
          <Link
            href={`/projects/${projectId}/knowledge/memory`}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-panel px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
          >
            <Brain className="h-3.5 w-3.5 text-emerald-400" /> Memory Timeline
          </Link>
          <button
            onClick={() => handleIndex('INCREMENTAL')}
            disabled={indexing}
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-40"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${indexing ? 'animate-spin' : ''}`} /> Incremental Index
          </button>
          <button
            onClick={() => handleIndex('FULL')}
            disabled={indexing}
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-panel px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-40"
          >
            <Database className="h-3.5 w-3.5" /> Full Re-Index
          </button>
        </div>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && (
        <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>
      )}

      {loading ? (
        <div className="text-xs text-slate-400">Loading Knowledge & Engineering Memory overview...</div>
      ) : (
        overview && (
          <>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Knowledge Entities"
                value={overview.counts?.totalEntities || 0}
                hint={`${overview.counts?.currentEntities || 0} current nodes`}
                tone="info"
              />
              <StatCard
                label="Relationships"
                value={overview.counts?.currentRelationships || 0}
                hint={`${overview.counts?.totalRelationships || 0} total edges`}
              />
              <StatCard
                label="Engineering Memories"
                value={overview.counts?.totalMemories || 0}
                hint={`${overview.counts?.unresolvedMemories || 0} unresolved items`}
                tone="success"
              />
              <StatCard
                label="Index Snapshot"
                value={overview.lastIndexedSnapshot?.status || 'NOT_INDEXED'}
                hint={
                  overview.lastIndexedSnapshot
                    ? `${overview.lastIndexedSnapshot.mode} · ${overview.lastIndexedSnapshot.filesDiscovered || 0} files`
                    : 'Trigger indexing above'
                }
              />
            </div>

            <div className="grid gap-6 lg:grid-cols-2">
              <Card
                title="Entities by Type"
                subtitle="Controlled engineering entity breakdown indexed from repository"
              >
                <div className="grid grid-cols-2 gap-2 text-xs">
                  {byEntityTypeEntries.length === 0 ? (
                    <div className="col-span-2 text-slate-500">No indexed entities yet.</div>
                  ) : (
                    byEntityTypeEntries.map(([etype, count]) => (
                      <div
                        key={etype}
                        className="flex items-center justify-between rounded border border-border bg-panel px-3 py-2"
                      >
                        <span className="font-mono text-slate-300">{etype}</span>
                        <span className="font-mono font-semibold text-blue-300">{count}</span>
                      </div>
                    ))
                  )}
                </div>
              </Card>

              <Card
                title="Long-Term Memory by Category"
                subtitle="Architectural knowledge, decisions, executions, and unresolved items"
              >
                <div className="grid grid-cols-2 gap-2 text-xs">
                  {byMemoryCategoryEntries.length === 0 ? (
                    <div className="col-span-2 text-slate-500">No engineering memories recorded yet.</div>
                  ) : (
                    byMemoryCategoryEntries.map(([cat, count]) => (
                      <div
                        key={cat}
                        className="flex items-center justify-between rounded border border-border bg-panel px-3 py-2"
                      >
                        <span className="font-mono text-slate-300">{cat}</span>
                        <span className="font-mono font-semibold text-emerald-300">{count}</span>
                      </div>
                    ))
                  )}
                </div>
              </Card>
            </div>

            <Card
              title="Bounded Engineering Context Builder Preview"
              subtitle="Inspect the exact bounded Knowledge Graph + Memory context supplied to Suggestions, Solutions, Coding, and Reflection"
            >
              <form onSubmit={handleTestContext} className="mb-4 flex gap-2">
                <input
                  value={contextQuery}
                  onChange={(e) => setContextQuery(e.target.value)}
                  placeholder="Query topic, file, or component (e.g. auth, latency, index)..."
                  className="flex-1 rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100 focus:border-blue-500 focus:outline-none"
                />
                <button
                  type="submit"
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500"
                >
                  <Search className="h-3.5 w-3.5" /> Retrieve Bounded Context
                </button>
              </form>
              {contextPreview && (
                <div className="grid gap-3 rounded border border-border bg-panel p-3 text-xs md:grid-cols-3">
                  <div>
                    <div className="font-semibold text-slate-200">
                      Relevant Entities ({contextPreview.relevantEntities?.length || 0})
                    </div>
                    <ul className="mt-1 space-y-1 text-slate-400">
                      {(contextPreview.relevantEntities || []).slice(0, 6).map((e) => (
                        <li key={e.id} className="truncate font-mono">
                          {e.name} [{e.entityType}]
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-200">
                      Memories ({contextPreview.historicalMemories?.length || 0}) & Unresolved ({contextPreview.unresolvedQuestions?.length || 0})
                    </div>
                    <ul className="mt-1 space-y-1 text-slate-400">
                      {[...(contextPreview.historicalMemories || []), ...(contextPreview.unresolvedQuestions || [])]
                        .slice(0, 6)
                        .map((m) => (
                          <li key={m.id} className="truncate">
                            [{m.category}] {m.title}
                          </li>
                        ))}
                    </ul>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-200">Provenance & Bounds</div>
                    <div className="mt-1 space-y-1 text-slate-400">
                      <div>Analysis Mode: {contextPreview.analysisMode || 'SOURCE_CODE_ONLY'}</div>
                      <div>Relationship Paths: {contextPreview.relationshipPaths?.length || 0}</div>
                      <div>Execution History: {contextPreview.executionHistory?.length || 0}</div>
                    </div>
                  </div>
                </div>
              )}
            </Card>

            <Card
              title="Recent Engineering Memories"
              action={
                <Link href={`/projects/${projectId}/knowledge/memory`} className="text-xs text-blue-400 hover:underline">
                  View all & correct →
                </Link>
              }
            >
              {recentMemories.length === 0 ? (
                <div className="text-xs text-slate-500">No engineering memories recorded yet.</div>
              ) : (
                <div className="divide-y divide-border">
                  {recentMemories.map((m) => (
                    <div key={m.id} className="flex flex-wrap items-start justify-between gap-2 py-2.5 text-xs">
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-slate-100">{m.title}</span>
                          <StatusBadge status={m.category} />
                          <StatusBadge status={m.provenance} />
                        </div>
                        <p className="mt-1 text-slate-400">{renderMemorySummary(m)}</p>
                      </div>
                      <StatusBadge status={m.validityStatus} />
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </>
        )
      )}
    </div>
  );
}
