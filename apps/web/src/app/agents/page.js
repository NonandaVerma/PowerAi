'use client';

import { useEffect, useState } from 'react';
import { Bot, Send } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, StatusBadge } from '@/components/ui/Primitives';

export default function AgentsPage() {
  const { activeProjectId } = useAuth();
  const [catalog, setCatalog] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [goal, setGoal] = useState('Analyze my application and identify its five most important engineering problems.');
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');

  async function load() {
    const cat = await api.getAgentCatalog().catch(() => []);
    setCatalog(cat);
    if (activeProjectId) {
      const list = await api.getAgentSessions(activeProjectId).catch(() => []);
      setSessions(list);
    }
  }

  useEffect(() => {
    load();
  }, [activeProjectId]);

  async function handleRunSupervisor(e) {
    e.preventDefault();
    if (!activeProjectId) return;
    setRunning(true);
    setError('');
    try {
      await api.startAgentSession(activeProjectId, { goal });
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-100">AI Agents & Central Orchestration</h1>
        <p className="text-xs text-slate-400">
          LangGraph Supervisor orchestrates specialized agents over Shared Intelligence Context with strict evidence verification.
        </p>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}

      <Card title="Dispatch Supervisor Agent" subtitle="Decomposes engineering goals across specialized intelligence agents">
        <form onSubmit={handleRunSupervisor} className="flex flex-col gap-3 sm:flex-row">
          <input
            type="text"
            required
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            className="flex-1 rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
          />
          <button
            type="submit"
            disabled={running || !activeProjectId}
            className="inline-flex items-center justify-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
          >
            <Send className="h-3.5 w-3.5" /> {running ? 'Orchestrating...' : 'Run Supervisor'}
          </button>
        </form>
      </Card>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <Card title="Session Execution History" className="lg:col-span-2">
          {!sessions.length ? (
            <p className="text-xs text-slate-500">No agent sessions executed for the selected project yet.</p>
          ) : (
            <div className="space-y-4">
              {sessions.map((s) => (
                <div key={s.id} className="rounded-md border border-border bg-panel p-4">
                  <div className="flex items-start justify-between gap-2">
                    <div className="text-xs font-semibold text-slate-100">{s.goal}</div>
                    <StatusBadge status={s.status} />
                  </div>
                  {s.finalSummary && (
                    <pre className="mt-2 whitespace-pre-wrap rounded bg-canvas p-3 font-mono text-[11px] text-slate-300">
                      {s.finalSummary}
                    </pre>
                  )}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {(s.executions || []).map((ex) => (
                      <div key={ex.id} className="rounded border border-border bg-surface px-2.5 py-1 font-mono text-[11px]">
                        <span className="text-cyan-300">{ex.agentKey}</span> · {ex.status} · {ex.durationMs ?? 0}ms
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title="Agent Registry" subtitle={`${catalog.length} agents with scoped tool permissions`}>
          <div className="max-h-[460px] space-y-2.5 overflow-y-auto">
            {catalog.map((a) => (
              <div key={a.key} className="rounded border border-border bg-panel p-3">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-100">
                  <Bot className="h-3.5 w-3.5 text-blue-400" />
                  {a.name}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">{a.role}</div>
                <div className="mt-2 flex flex-wrap gap-1">
                  {a.tools.map((t) => (
                    <span key={t} className="rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-slate-400">
                      {t}
                    </span>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
