'use client';

import { useEffect, useState } from 'react';
import { Play, TestTube2 } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatusBadge } from '@/components/ui/Primitives';

export default function TestingPage() {
  const { activeProjectId } = useAuth();
  const [data, setData] = useState({ suites: [], executions: [] });
  const [running, setRunning] = useState(false);

  async function load() {
    if (!activeProjectId) return;
    const res = await api.getTests(activeProjectId).catch(() => ({ suites: [], executions: [] }));
    setData(res);
  }

  useEffect(() => {
    load();
  }, [activeProjectId]);

  async function handleRun() {
    setRunning(true);
    try {
      await api.runTests(activeProjectId);
      await load();
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Quality & Test Intelligence</h1>
          <p className="text-xs text-slate-400">
            Valid, relevant, and executable test discovery and isolated sandbox execution results.
          </p>
        </div>
        <button
          onClick={handleRun}
          disabled={running || !activeProjectId}
          className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
        >
          <Play className="h-3.5 w-3.5" /> {running ? 'Executing Tests...' : 'Run Project Test Suite'}
        </button>
      </div>

      <Card title="Test Execution History">
        {!data.executions?.length ? (
          <EmptyState
            icon={TestTube2}
            title="No test executions recorded"
            description="Run the project test suite to verify genuine pass/fail status in an isolated environment."
          />
        ) : (
          <div className="space-y-2.5">
            {data.executions.map((ex) => (
              <div key={ex.id} className="flex items-center justify-between rounded border border-border bg-panel px-4 py-3 text-xs">
                <div>
                  <div className="font-mono text-slate-200">
                    Passed: {ex.passedTests} / Total: {ex.totalTests} · Duration: {ex.durationMs ?? 0}ms
                  </div>
                  <div className="text-[11px] text-slate-500">{new Date(ex.executedAt).toLocaleString()}</div>
                </div>
                <StatusBadge status={ex.status} />
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
