'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { ClipboardCheck, Sparkles } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import ReflectionDetailView from '@/components/reflections/ReflectionDetailView';
import { Card, EmptyState, StatusBadge } from '@/components/ui/Primitives';

export default function ReflectionsPage() {
  const { activeProjectId } = useAuth();
  const [reports, setReports] = useState([]);
  const [selectedDetail, setSelectedDetail] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState('');

  const loadReports = useCallback(async () => {
    if (!activeProjectId) return;
    try {
      const res = await api.getReflections(activeProjectId);
      const list = Array.isArray(res?.items) ? res.items : [];
      setReports(list);
      if (list.length > 0) {
        const detail = await api.getReflectionDetail(activeProjectId, list[0].id).catch(() => list[0]);
        setSelectedDetail(detail);
      } else {
        setSelectedDetail(null);
      }
    } catch (err) {
      setError(err.message);
    }
  }, [activeProjectId]);

  useEffect(() => {
    loadReports();
  }, [loadReports]);

  async function handleSelectReport(id) {
    if (!activeProjectId) return;
    try {
      const detail = await api.getReflectionDetail(activeProjectId, id);
      setSelectedDetail(detail);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleGenerateReflection() {
    if (!activeProjectId) return;
    setBusy(true);
    setError('');
    setBanner('');
    try {
      const tasks = await api.getTasks(activeProjectId).catch(() => []);
      const latestTaskId = tasks?.[0]?.id || undefined;
      const res = await api.generateReflection(activeProjectId, {
        ...(latestTaskId ? { taskId: latestTaskId } : {}),
      });
      setBanner(`Generated reflection report (${res.overallOutcome}).`);
      await loadReports();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!activeProjectId) {
    return (
      <EmptyState
        icon={ClipboardCheck}
        title="No project selected"
        description="Select a project to review improvement reflections and production metric evaluations."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Reflection &amp; Impact Evaluation Center</h1>
          <p className="text-xs text-slate-400">
            Independent assessment separating implementation, technical validation, deployment state, and production metric impact.
          </p>
        </div>
        <button
          type="button"
          onClick={handleGenerateReflection}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded border border-blue-500/40 bg-blue-600/25 px-3.5 py-2 text-xs font-medium text-blue-100 hover:bg-blue-600/35"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {busy ? 'Generating Reflection...' : 'Generate Reflection Report'}
        </button>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">{error}</div>}
      {banner && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200">{banner}</div>}

      {!reports.length ? (
        <EmptyState
          icon={ClipboardCheck}
          title="No reflection reports generated yet"
          description="Generate a reflection report on an improvement task or let an active Improvement Loop complete its observation window."
        />
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          <div className="space-y-2.5 lg:col-span-4">
            <Card title="Reflection History">
              <div className="space-y-2">
                {reports.map((rp) => (
                  <button
                    type="button"
                    key={rp.id}
                    onClick={() => handleSelectReport(rp.id)}
                    className={`w-full rounded border p-3 text-left text-xs ${
                      selectedDetail?.id === rp.id
                        ? 'border-blue-500/60 bg-blue-500/10'
                        : 'border-border bg-panel/40 hover:border-slate-600'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <StatusBadge status={rp.overallOutcome} />
                      <span className="font-mono text-[10px] text-slate-400">{rp.generationMode}</span>
                    </div>
                    <p className="mt-1.5 line-clamp-2 text-slate-200">{rp.summary}</p>
                    <div className="mt-1.5 flex items-center justify-between text-[10px] text-slate-400">
                      <span>{new Date(rp.createdAt).toLocaleString()}</span>
                      <Link
                        href={`/reflections/${rp.id}`}
                        className="text-blue-400 hover:underline"
                        onClick={(e) => e.stopPropagation()}
                      >
                        Permalink →
                      </Link>
                    </div>
                  </button>
                ))}
              </div>
            </Card>
          </div>
          <div className="lg:col-span-8">
            <ReflectionDetailView report={selectedDetail} />
          </div>
        </div>
      )}
    </div>
  );
}
