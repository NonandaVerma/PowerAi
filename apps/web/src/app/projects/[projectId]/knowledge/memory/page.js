'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { CheckCircle2, Plus } from 'lucide-react';
import { api } from '@/lib/api-client';
import { Card, StatusBadge } from '@/components/ui/Primitives';

const MEMORY_CATEGORIES = [
  '',
  'ARCHITECTURE',
  'ENGINEERING',
  'DECISION',
  'EXECUTION',
  'OPERATIONAL',
  'UNRESOLVED',
];

function extractSummary(m) {
  if (!m?.content || typeof m.content !== 'object') return m?.memoryType || '';
  if (typeof m.content.summary === 'string') return m.content.summary;
  return Object.entries(m.content)
    .slice(0, 5)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(' · ');
}

export default function ProjectEngineeringMemoryPage() {
  const params = useParams();
  const projectId = params?.projectId;
  const [memories, setMemories] = useState([]);
  const [category, setCategory] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedMemory, setSelectedMemory] = useState(null);
  const [correctionSummary, setCorrectionSummary] = useState('');
  const [correctionTitle, setCorrectionTitle] = useState('');
  const [correctionValidity, setCorrectionValidity] = useState('CURRENT');
  const [correctionNote, setCorrectionNote] = useState('');
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState('DECISION');
  const [newSummary, setNewSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const loadMemories = useCallback(async () => {
    if (!projectId) return;
    setError('');
    try {
      const qs = new URLSearchParams({ limit: '100' });
      if (category) qs.set('category', category);
      if (searchTerm.trim()) qs.set('q', searchTerm.trim());
      const res = await api.getEngineeringMemory(projectId, qs.toString());
      setMemories(Array.isArray(res?.items) ? res.items : []);
    } catch (err) {
      setError(err.message);
    }
  }, [projectId, category, searchTerm]);

  useEffect(() => {
    loadMemories();
  }, [loadMemories]);

  async function handleCreateMemory(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await api.createEngineeringMemory(projectId, {
        category: newCategory,
        memoryType: 'HUMAN_NOTE',
        title: newTitle,
        content: { summary: newSummary },
      });
      setNewTitle('');
      setNewSummary('');
      setMessage('Recorded human-confirmed engineering memory.');
      await loadMemories();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleApplyCorrection(e) {
    e.preventDefault();
    if (!selectedMemory) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const updated = await api.correctEngineeringMemory(projectId, selectedMemory.id, {
        action: 'CORRECT',
        title: correctionTitle || undefined,
        content: correctionSummary ? { summary: correctionSummary } : undefined,
        validityStatus: correctionValidity,
        note: correctionNote || 'Human engineer verification adjustment',
      });
      setSelectedMemory(updated);
      setCorrectionNote('');
      setMessage(
        `Updated memory "${updated.title}" to provenance HUMAN_CONFIRMED (original evidence preserved in humanCorrections history).`
      );
      await loadMemories();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function selectForInspection(m) {
    setSelectedMemory(m);
    setCorrectionTitle(m.title);
    setCorrectionSummary(extractSummary(m));
    setCorrectionValidity(m.validityStatus);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Link href={`/projects/${projectId}/knowledge`} className="hover:text-slate-200">
              Knowledge Overview
            </Link>
            <span>/</span>
            <span className="text-slate-200">Engineering Memory</span>
          </div>
          <h1 className="mt-1 text-lg font-semibold text-slate-100">Long-Term Engineering Memory & Corrections</h1>
          <p className="text-xs text-slate-400">
            Audit architecture facts, decision records, execution lessons, unresolved issues, and apply non-destructive human corrections.
          </p>
        </div>
        <Link
          href={`/projects/${projectId}/knowledge/graph`}
          className="rounded-md border border-border bg-panel px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
        >
          Open Graph Explorer
        </Link>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && (
        <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title="Record Engineering Memory / ADR" className="lg:col-span-1">
          <form onSubmit={handleCreateMemory} className="space-y-3 text-xs">
            <div>
              <label className="mb-1 block text-slate-400">Category</label>
              <select
                value={newCategory}
                onChange={(e) => setNewCategory(e.target.value)}
                className="w-full rounded border border-border bg-panel px-2.5 py-1.5 text-slate-200"
              >
                {MEMORY_CATEGORIES.filter(Boolean).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Title</label>
              <input
                required
                minLength={3}
                value={newTitle}
                onChange={(e) => setNewTitle(e.target.value)}
                placeholder="e.g. Never mutate production branches"
                className="w-full rounded border border-border bg-panel px-2.5 py-1.5 text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-slate-400">Summary / Rationale</label>
              <textarea
                required
                rows={3}
                value={newSummary}
                onChange={(e) => setNewSummary(e.target.value)}
                placeholder="Document technical constraints, architectural rationale, or known risk..."
                className="w-full rounded border border-border bg-panel px-2.5 py-1.5 text-slate-100"
              />
            </div>
            <button
              type="submit"
              disabled={busy}
              className="inline-flex w-full items-center justify-center gap-1.5 rounded-md bg-blue-600 px-3 py-2 font-medium text-white hover:bg-blue-500 disabled:opacity-40"
            >
              <Plus className="h-3.5 w-3.5" /> Save Memory Entry
            </button>
          </form>
        </Card>

        <Card title="Human Verification & Correction" className="lg:col-span-2">
          {!selectedMemory ? (
            <div className="text-xs text-slate-500">
              Select a memory record below to inspect its provenance, source files, and submit a non-destructive human correction.
            </div>
          ) : (
            <form onSubmit={handleApplyCorrection} className="space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-slate-400">Key: {selectedMemory.memoryKey}</span>
                <div className="flex gap-1.5">
                  <StatusBadge status={selectedMemory.category} />
                  <StatusBadge status={selectedMemory.provenance} />
                  <StatusBadge status={selectedMemory.validityStatus} />
                </div>
              </div>
              <div className="grid gap-3 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-slate-400">Corrected Title</label>
                  <input
                    value={correctionTitle}
                    onChange={(e) => setCorrectionTitle(e.target.value)}
                    className="w-full rounded border border-border bg-panel px-2.5 py-1.5 text-slate-100"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-slate-400">Validity Status</label>
                  <select
                    value={correctionValidity}
                    onChange={(e) => setCorrectionValidity(e.target.value)}
                    className="w-full rounded border border-border bg-panel px-2.5 py-1.5 text-slate-200"
                  >
                    <option value="CURRENT">CURRENT</option>
                    <option value="HISTORICAL">HISTORICAL</option>
                    <option value="SUPERSEDED">SUPERSEDED</option>
                    <option value="UNVERIFIED">UNVERIFIED</option>
                    <option value="INVALIDATED">INVALIDATED</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="mb-1 block text-slate-400">Corrected Summary</label>
                <textarea
                  rows={2}
                  value={correctionSummary}
                  onChange={(e) => setCorrectionSummary(e.target.value)}
                  className="w-full rounded border border-border bg-panel px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <div>
                <label className="mb-1 block text-slate-400">Correction Rationale</label>
                <input
                  value={correctionNote}
                  onChange={(e) => setCorrectionNote(e.target.value)}
                  placeholder="Why was this AI-generated or inferred memory corrected?"
                  className="w-full rounded border border-border bg-panel px-2.5 py-1.5 text-slate-100"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-2 font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
              >
                <CheckCircle2 className="h-3.5 w-3.5" /> Apply Human Correction (Preserve Evidence)
              </button>
              {Array.isArray(selectedMemory.humanCorrections) && selectedMemory.humanCorrections.length > 0 && (
                <div className="rounded border border-border bg-panel p-2.5 text-[11px] text-slate-400">
                  <div className="font-semibold text-slate-300">
                    Preserved Correction History ({selectedMemory.humanCorrections.length})
                  </div>
                  {selectedMemory.humanCorrections.map((h, i) => (
                    <div key={i} className="mt-1">
                      {h.timestamp}: action={h.action}, previousTitle=&quot;{h.previousTitle}&quot;, note=&quot;{h.note}&quot;
                    </div>
                  ))}
                </div>
              )}
            </form>
          )}
        </Card>
      </div>

      <Card
        title="Memory Timeline"
        action={
          <div className="flex flex-wrap gap-2">
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="rounded border border-border bg-panel px-2.5 py-1 text-xs text-slate-200"
            >
              {MEMORY_CATEGORIES.map((c) => (
                <option key={c || 'ALL'} value={c}>
                  {c || 'All Categories'}
                </option>
              ))}
            </select>
            <input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter memories..."
              className="rounded border border-border bg-panel px-2.5 py-1 text-xs text-slate-100"
            />
          </div>
        }
      >
        <div className="divide-y divide-border text-xs">
          {memories.length === 0 ? (
            <div className="py-4 text-slate-500">No engineering memories match the active filter.</div>
          ) : (
            memories.map((m) => (
              <div
                key={m.id}
                onClick={() => selectForInspection(m)}
                className={`cursor-pointer py-3 transition hover:bg-panel/50 ${
                  selectedMemory?.id === m.id ? 'bg-blue-600/10 px-2' : ''
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-slate-100">{m.title}</span>
                    <StatusBadge status={m.category} />
                    <StatusBadge status={m.provenance} />
                  </div>
                  <StatusBadge status={m.validityStatus} />
                </div>
                <p className="mt-1 text-slate-400">{extractSummary(m)}</p>
                {Array.isArray(m.relatedFilePaths) && m.relatedFilePaths.length > 0 && (
                  <div className="mt-1 font-mono text-[11px] text-slate-500">
                    Files: {m.relatedFilePaths.join(', ')}
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      </Card>
    </div>
  );
}
