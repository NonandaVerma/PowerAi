'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  Compass,
  GitBranch,
  History,
  Layers,
  Lightbulb,
  RefreshCw,
  Scale,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, SeverityBadge, StatCard, StatusBadge } from '@/components/ui/Primitives';

const WEIGHT_PRESETS = {
  balanced: {
    label: 'Balanced (Default)',
    weights: {
      goal_alignment: 0.2,
      confidence: 0.18,
      effort: 0.14,
      complexity: 0.12,
      regression_risk: 0.14,
      maintainability: 0.1,
      scalability: 0.06,
      security: 0.06,
    },
  },
  safety_first: {
    label: 'Safety & Low Risk First',
    weights: {
      goal_alignment: 0.15,
      confidence: 0.2,
      effort: 0.12,
      complexity: 0.13,
      regression_risk: 0.25,
      maintainability: 0.05,
      scalability: 0.03,
      security: 0.07,
    },
  },
  high_impact: {
    label: 'Maximum Goal & Scalability Impact',
    weights: {
      goal_alignment: 0.3,
      confidence: 0.15,
      effort: 0.08,
      complexity: 0.08,
      regression_risk: 0.1,
      maintainability: 0.1,
      scalability: 0.12,
      security: 0.07,
    },
  },
  quick_wins: {
    label: 'Quick & Verified Wins',
    weights: {
      goal_alignment: 0.16,
      confidence: 0.22,
      effort: 0.24,
      complexity: 0.18,
      regression_risk: 0.12,
      maintainability: 0.04,
      scalability: 0.02,
      security: 0.02,
    },
  },
};

function ValidationBadge({ status }) {
  const styles = {
    VERIFIED_APPROACH: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    PROBABLE_APPROACH: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    HYPOTHETICAL_APPROACH: 'border-slate-500/40 bg-slate-700/40 text-slate-300',
  }[status] || 'border-slate-700 bg-slate-800 text-slate-300';

  return (
    <span className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-medium ${styles}`}>
      {status || 'UNVALIDATED'}
    </span>
  );
}

function certaintyTone(certainty) {
  if (certainty === 'CONFIRMED_ISSUE') return 'border-rose-500/40 bg-rose-500/15 text-rose-300';
  if (certainty === 'PROBABLE_ISSUE') return 'border-amber-500/40 bg-amber-500/15 text-amber-300';
  return 'border-sky-500/40 bg-sky-500/15 text-sky-300';
}

export default function SuggestionsAndSolutionsPage() {
  const { activeProjectId } = useAuth();
  const [suggestions, setSuggestions] = useState([]);
  const [selectedSuggestionId, setSelectedSuggestionId] = useState(null);
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [proposals, setProposals] = useState([]);
  const [comparisonPayload, setComparisonPayload] = useState(null);
  const [historyItems, setHistoryItems] = useState([]);
  const [activeTab, setActiveTab] = useState('proposals'); // proposals | compare | history
  const [weightPreset, setWeightPreset] = useState('balanced');
  const [rejectReasonById, setRejectReasonById] = useState({});
  const [busyAction, setBusyAction] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);
  const [bannerMsg, setBannerMsg] = useState(null);

  const loadSuggestions = useCallback(async () => {
    if (!activeProjectId) return;
    try {
      const list = await api.getSuggestions(activeProjectId);
      const normalized = Array.isArray(list) ? list : [];
      setSuggestions(normalized);
      if (normalized.length > 0) {
        setSelectedSuggestionId((prev) =>
          prev && normalized.some((item) => item.id === prev) ? prev : normalized[0].id
        );
      } else {
        setSelectedSuggestionId(null);
      }
    } catch (err) {
      setErrorMsg(err.message);
      setSuggestions([]);
    }
  }, [activeProjectId]);

  const loadHistory = useCallback(async () => {
    if (!activeProjectId) return;
    try {
      const res = await api.getSolutionHistory(activeProjectId);
      setHistoryItems(Array.isArray(res) ? res : []);
    } catch {
      setHistoryItems([]);
    }
  }, [activeProjectId]);

  const loadSolutionsForSuggestion = useCallback(async (suggestionId) => {
    if (!activeProjectId || !suggestionId) {
      setProposals([]);
      setComparisonPayload(null);
      return;
    }
    try {
      const [solRes, cmpRes] = await Promise.all([
        api.getSuggestionSolutions(activeProjectId, suggestionId),
        api.compareSolutions(activeProjectId, suggestionId).catch(() => null),
      ]);
      setProposals(Array.isArray(solRes) ? solRes : []);
      setComparisonPayload(cmpRes || null);
    } catch {
      setProposals([]);
      setComparisonPayload(null);
    }
  }, [activeProjectId]);

  useEffect(() => {
    loadSuggestions();
    loadHistory();
  }, [loadSuggestions, loadHistory]);

  useEffect(() => {
    if (selectedSuggestionId) {
      loadSolutionsForSuggestion(selectedSuggestionId);
    }
  }, [selectedSuggestionId, loadSolutionsForSuggestion]);

  const filteredSuggestions = useMemo(() => {
    if (statusFilter === 'ALL') return suggestions;
    return suggestions.filter((s) => s.status === statusFilter);
  }, [suggestions, statusFilter]);

  const selectedSuggestion = useMemo(
    () => suggestions.find((s) => s.id === selectedSuggestionId) || null,
    [suggestions, selectedSuggestionId]
  );

  const recommendedProposal = useMemo(
    () => proposals.find((p) => p.isRecommended) || proposals.find((p) => p.status === 'SELECTED') || null,
    [proposals]
  );

  const singleSolutionReason = useMemo(
    () => comparisonPayload?.singleSolutionReason || proposals.find((p) => p.singleSolutionReason)?.singleSolutionReason || null,
    [comparisonPayload, proposals]
  );

  const stats = useMemo(() => {
    const accepted = suggestions.filter((s) => s.status === 'ACCEPTED').length;
    const selectedSol = historyItems.filter((h) => h.status === 'SELECTED').length;
    return {
      totalSuggestions: suggestions.length,
      accepted,
      proposalsCount: proposals.length,
      selectedCount: selectedSol,
    };
  }, [suggestions, proposals, historyItems]);

  async function handleGenerateSuggestions() {
    if (!activeProjectId) return;
    setBusyAction('generate_suggestions');
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const res = await api.generateSuggestions(activeProjectId, {});
      setBannerMsg(
        `Generated ${res.suggestions?.length || 0} evidence-backed suggestion(s) (${res.deduplicatedCount || 0} deduplicated).`
      );
      await loadSuggestions();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSuggestionDecision(suggestionId, status) {
    if (!activeProjectId) return;
    setBusyAction(`sugg_${status}_${suggestionId}`);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      await api.updateSuggestionStatus(activeProjectId, suggestionId, { status });
      setBannerMsg(`Suggestion marked ${status}.`);
      await loadSuggestions();
      await loadSolutionsForSuggestion(suggestionId);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExploreSolutions(forceRegenerate = false) {
    if (!activeProjectId || !selectedSuggestionId) return;
    setBusyAction(forceRegenerate ? 'regenerate_solutions' : 'explore_solutions');
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const weights = WEIGHT_PRESETS[weightPreset]?.weights || WEIGHT_PRESETS.balanced.weights;
      const res = await api.exploreSolutions(activeProjectId, selectedSuggestionId, {
        forceRegenerate,
        comparisonWeights: weights,
      });
      setBannerMsg(
        res.alreadyExplored
          ? `Loaded existing v${res.version} solution exploration (${res.proposals?.length || 0} proposal(s)).`
          : `Explored ${res.proposals?.length || 0} solution proposal(s) at version v${res.version}.`
      );
      await loadSolutionsForSuggestion(selectedSuggestionId);
      await loadHistory();
      setActiveTab('proposals');
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSelectSolution(solutionId) {
    if (!activeProjectId) return;
    setBusyAction(`select_${solutionId}`);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      await api.selectSolution(activeProjectId, solutionId, {
        notes: 'Selected from Suggestions & Solutions Exploration Console',
      });
      setBannerMsg(
        'Solution selected and persisted. Click "Start Coding Implementation" to run the Phase F Autonomous Coding Agent inside an isolated sandbox.'
      );
      await Promise.all([loadSolutionsForSuggestion(selectedSuggestionId), loadHistory(), loadSuggestions()]);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStartImplementation(solutionId) {
    if (!activeProjectId) return;
    setBusyAction(`implement_${solutionId}`);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      const task = await api.implementSolution(activeProjectId, solutionId, { executeNow: true });
      setBannerMsg(
        `Autonomous coding execution finished with status ${task.status} on branch ${task.branchName || 'sandbox'}. Inspect diffs, test logs, and approvals in Engineering Tasks.`
      );
      await loadHistory();
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRejectSolution(solutionId) {
    if (!activeProjectId) return;
    const reason = (rejectReasonById[solutionId] || '').trim() || 'Rejected by engineer during solution review';
    setBusyAction(`reject_${solutionId}`);
    setErrorMsg(null);
    setBannerMsg(null);
    try {
      await api.rejectSolution(activeProjectId, solutionId, { reason });
      setBannerMsg('Solution proposal rejected and recorded in audit history.');
      await Promise.all([loadSolutionsForSuggestion(selectedSuggestionId), loadHistory()]);
    } catch (err) {
      setErrorMsg(err.message);
    } finally {
      setBusyAction(null);
    }
  }

  if (!activeProjectId) {
    return (
      <EmptyState
        icon={Lightbulb}
        title="No project selected"
        description="Create or select a project from the Projects view to review evidence-backed suggestions and explore solutions."
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Suggestions & Solutions Exploration</h1>
          <p className="text-xs text-slate-400">
            Review verified Phase D engineering suggestions, inspect evidence, and explore comparative Phase E solution architectures before any code change.
          </p>
        </div>
        <button
          type="button"
          onClick={handleGenerateSuggestions}
          disabled={busyAction === 'generate_suggestions'}
          className="inline-flex items-center gap-2 rounded-md border border-blue-500/40 bg-blue-600/20 px-3.5 py-2 text-xs font-medium text-blue-200 hover:bg-blue-600/30 disabled:opacity-50"
        >
          <Sparkles className="h-3.5 w-3.5" />
          {busyAction === 'generate_suggestions' ? 'Generating Suggestions...' : 'Generate Suggestions'}
        </button>
      </div>

      {errorMsg && (
        <div className="rounded-md border border-rose-500/40 bg-rose-500/10 px-4 py-2.5 text-xs text-rose-200">
          {errorMsg}
        </div>
      )}
      {bannerMsg && (
        <div className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200">
          {bannerMsg}
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Suggestions" value={stats.totalSuggestions} hint="Evidence-backed opportunities" tone="info" />
        <StatCard label="Accepted" value={stats.accepted} hint="Ready for solution exploration" tone="success" />
        <StatCard label="Current Proposals" value={stats.proposalsCount} hint="For active suggestion" tone="default" />
        <StatCard label="Selected Solutions" value={stats.selectedCount} hint="Across project history" tone="warning" />
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Left column: Suggestions List */}
        <div className="space-y-3 lg:col-span-4">
          <Card
            title="Engineering Suggestions"
            subtitle="Select a suggestion to inspect evidence & explore solutions"
            action={
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="rounded border border-border bg-panel px-2 py-1 text-[11px] text-slate-200"
              >
                <option value="ALL">All Statuses</option>
                <option value="PENDING">Pending</option>
                <option value="ACCEPTED">Accepted</option>
                <option value="DISMISSED">Dismissed</option>
              </select>
            }
          >
            {!filteredSuggestions.length ? (
              <EmptyState
                icon={Lightbulb}
                title="No suggestions match filter"
                description="Run repository analysis and click Generate Suggestions to synthesize evidence-backed opportunities."
              />
            ) : (
              <div className="space-y-2.5">
                {filteredSuggestions.map((s) => {
                  const isSelected = s.id === selectedSuggestionId;
                  return (
                    <button
                      type="button"
                      key={s.id}
                      onClick={() => setSelectedSuggestionId(s.id)}
                      className={`w-full rounded-md border p-3 text-left transition ${
                        isSelected
                          ? 'border-blue-500/60 bg-blue-500/10'
                          : 'border-border bg-panel/50 hover:border-slate-600'
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5">
                          <SeverityBadge severity={s.severity} />
                          <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${certaintyTone(s.certaintyLevel)}`}>
                            {s.certaintyLevel}
                          </span>
                        </div>
                        <StatusBadge status={s.status} />
                      </div>
                      <p className="mt-2 text-xs font-medium text-slate-100">{s.problemStatement}</p>
                      <div className="mt-2 flex items-center justify-between font-mono text-[10px] text-slate-400">
                        <span>{s.sourceType}</span>
                        <span>Priority {(s.priorityScore ?? 0).toFixed(2)} · Conf {Math.round((s.confidence ?? 0) * 100)}%</span>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </Card>
        </div>

        {/* Right column: Evidence Inspector + Phase E Solutions Workspace */}
        <div className="space-y-5 lg:col-span-8">
          {!selectedSuggestion ? (
            <EmptyState
              icon={Compass}
              title="Select a suggestion"
              description="Choose an evidence-backed suggestion from the left panel to review its supporting telemetry/findings and explore candidate solutions."
            />
          ) : (
            <>
              {/* Suggestion Detail & Evidence Inspector */}
              <Card
                title={selectedSuggestion.problemStatement}
                subtitle={`Source: ${selectedSuggestion.sourceType} · Priority ${(selectedSuggestion.priorityScore ?? 0).toFixed(2)} · Confidence ${Math.round((selectedSuggestion.confidence ?? 0) * 100)}%`}
                action={
                  <div className="flex flex-wrap items-center gap-2">
                    <StatusBadge status={selectedSuggestion.status} />
                    {selectedSuggestion.status !== 'ACCEPTED' && (
                      <button
                        type="button"
                        onClick={() => handleSuggestionDecision(selectedSuggestion.id, 'ACCEPTED')}
                        disabled={!!busyAction}
                        className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-medium text-emerald-200 hover:bg-emerald-500/25"
                      >
                        <CheckCircle2 className="h-3.5 w-3.5" />
                        Accept Suggestion
                      </button>
                    )}
                    {selectedSuggestion.status !== 'DISMISSED' && (
                      <button
                        type="button"
                        onClick={() => handleSuggestionDecision(selectedSuggestion.id, 'DISMISSED')}
                        disabled={!!busyAction}
                        className="inline-flex items-center gap-1 rounded border border-slate-600 bg-panel px-2.5 py-1 text-[11px] font-medium text-slate-300 hover:bg-slate-800"
                      >
                        <XCircle className="h-3.5 w-3.5" />
                        Dismiss
                      </button>
                    )}
                  </div>
                }
              >
                <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                  <div className="space-y-2 rounded border border-border bg-panel/40 p-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Recommended Investigation & Expected Impact
                    </div>
                    <p className="text-xs text-slate-200">{selectedSuggestion.recommendedAction}</p>
                    <p className="text-xs text-slate-400">{selectedSuggestion.expectedImpact}</p>
                    {selectedSuggestion.affectedComponents?.length > 0 && (
                      <div className="pt-1">
                        <span className="text-[11px] text-slate-400">Affected Files / Components:</span>
                        <div className="mt-1 flex flex-wrap gap-1.5">
                          {selectedSuggestion.affectedComponents.map((comp) => (
                            <span
                              key={comp}
                              className="rounded border border-border bg-canvas px-2 py-0.5 font-mono text-[10px] text-slate-300"
                            >
                              {comp}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="space-y-2 rounded border border-border bg-panel/40 p-3">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Verified Evidence Traceability ({selectedSuggestion.evidenceRefs?.length || 0})
                    </div>
                    <div className="max-h-40 space-y-1.5 overflow-auto pr-1">
                      {(selectedSuggestion.evidenceRefs || []).map((ev, idx) => (
                        <div key={`${ev.type || 'ev'}-${idx}`} className="rounded border border-border bg-canvas p-2 text-[11px]">
                          <div className="flex items-center justify-between font-mono text-[10px] text-blue-300">
                            <span>{ev.type || 'EVIDENCE'}</span>
                            {(ev.file || ev.filePath) && (
                              <span className="truncate text-slate-400">{ev.file || ev.filePath}</span>
                            )}
                          </div>
                          <div className="mt-0.5 text-slate-300">{ev.summary || ev.title || ev.id}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* Exploration Action Bar */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
                  <div className="flex items-center gap-2 text-xs text-slate-400">
                    <Scale className="h-4 w-4 text-blue-400" />
                    <span>Scoring Profile (used on exploration):</span>
                    <select
                      value={weightPreset}
                      onChange={(e) => setWeightPreset(e.target.value)}
                      className="rounded border border-border bg-panel px-2.5 py-1 text-xs text-slate-200"
                    >
                      {Object.entries(WEIGHT_PRESETS).map(([key, preset]) => (
                        <option key={key} value={key}>
                          {preset.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {selectedSuggestion.status !== 'ACCEPTED' ? (
                      <span className="text-xs text-amber-300">
                        Accept this suggestion first to unlock Phase E solution exploration.
                      </span>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => handleExploreSolutions(false)}
                          disabled={!!busyAction}
                          className="inline-flex items-center gap-1.5 rounded-md border border-blue-500/40 bg-blue-600/25 px-3 py-1.5 text-xs font-medium text-blue-100 hover:bg-blue-600/35 disabled:opacity-50"
                        >
                          <Compass className="h-3.5 w-3.5" />
                          {busyAction === 'explore_solutions' ? 'Exploring Solutions...' : 'Explore Solutions'}
                        </button>
                        {proposals.length > 0 && (
                          <button
                            type="button"
                            onClick={() => handleExploreSolutions(true)}
                            disabled={!!busyAction}
                            className="inline-flex items-center gap-1.5 rounded-md border border-slate-600 bg-panel px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800 disabled:opacity-50"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            {busyAction === 'regenerate_solutions' ? 'Regenerating...' : 'New Exploration Version'}
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              </Card>

              {/* Sub-navigation Tabs */}
              <div className="flex flex-wrap items-center gap-2 border-b border-border pb-2">
                <button
                  type="button"
                  onClick={() => setActiveTab('proposals')}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium ${
                    activeTab === 'proposals' ? 'bg-blue-600/25 text-blue-200' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Layers className="h-3.5 w-3.5" />
                  Candidate Proposals ({proposals.length})
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('compare')}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium ${
                    activeTab === 'compare' ? 'bg-blue-600/25 text-blue-200' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <Scale className="h-3.5 w-3.5" />
                  Side-by-Side Comparison Matrix
                </button>
                <button
                  type="button"
                  onClick={() => setActiveTab('history')}
                  className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-medium ${
                    activeTab === 'history' ? 'bg-blue-600/25 text-blue-200' : 'text-slate-400 hover:text-slate-200'
                  }`}
                >
                  <History className="h-3.5 w-3.5" />
                  Project Solution History ({historyItems.length})
                </button>
              </div>

              {activeTab === 'proposals' && (
                <>
                  {!proposals.length ? (
                    <EmptyState
                      icon={GitBranch}
                      title="No solution proposals generated for this suggestion yet"
                      description={
                        selectedSuggestion.status === 'ACCEPTED'
                          ? 'Click Explore Solutions above to inspect the repository context and generate comparative solution options.'
                          : 'Accept this suggestion first, then click Explore Solutions.'
                      }
                    />
                  ) : (
                    <div className="space-y-4">
                      {singleSolutionReason && (
                        <div className="flex items-start gap-2.5 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-xs text-amber-200">
                          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                          <div>
                            <div className="font-semibold">Single Technically Sound Remediation</div>
                            <p className="mt-0.5 text-amber-100/90">{singleSolutionReason}</p>
                          </div>
                        </div>
                      )}

                      {recommendedProposal && (
                        <div className="flex items-start gap-2.5 rounded-md border border-emerald-500/40 bg-emerald-500/10 p-3.5 text-xs text-emerald-100">
                          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
                          <div>
                            <div className="font-semibold text-emerald-200">
                              Recommended Approach: {recommendedProposal.title} (Score{' '}
                              {(recommendedProposal.comparisonScore ?? 0).toFixed(1)}/100)
                            </div>
                            <p className="mt-1 text-emerald-100/90">
                              {recommendedProposal.recommendationRationale ||
                                'Highest composite comparison score across confidence, verified evidence, safety, and impact.'}
                            </p>
                          </div>
                        </div>
                      )}

                      {proposals.map((p) => {
                        const pros = Array.isArray(p.comparisonMetadata?.advantages)
                          ? p.comparisonMetadata.advantages
                          : [];
                        const cons = Array.isArray(p.comparisonMetadata?.disadvantages)
                          ? p.comparisonMetadata.disadvantages
                          : Array.isArray(p.risks?.disadvantages)
                            ? p.risks.disadvantages
                            : [];
                        const tradeOffNote = p.comparisonMetadata?.tradeOffs || p.risks?.tradeOffs || '';
                        const isDecided = p.status === 'SELECTED' || p.status === 'SUPERSEDED';

                        return (
                          <Card
                            key={p.id}
                            title={
                              <span className="flex flex-wrap items-center gap-2">
                                <span>{p.title}</span>
                                <span className="rounded border border-border bg-panel px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                                  v{p.version} · {p.category || 'GENERAL'}
                                </span>
                                {p.isRecommended && (
                                  <span className="rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                                    RECOMMENDED
                                  </span>
                                )}
                              </span>
                            }
                            subtitle={`Composite Score ${(p.comparisonScore ?? 0).toFixed(1)}/100 · Confidence ${Math.round((p.confidenceScore ?? 0) * 100)}% · Effort ${p.estimatedEffort || p.complexity} · Imp. Risk ${p.implementationRisk || '—'} · Regr. Risk ${p.regressionRisk || '—'}`}
                            action={
                              <div className="flex flex-wrap items-center gap-1.5">
                                <ValidationBadge status={p.validationStatus} />
                                <StatusBadge status={p.status} />
                              </div>
                            }
                          >
                            <div className="space-y-4 text-xs">
                              <div>
                                <p className="font-medium text-slate-100">{p.proposedImplementation}</p>
                                {p.technicalApproach && <p className="mt-1 text-slate-300">{p.technicalApproach}</p>}
                                {p.expectedOutcome && (
                                  <p className="mt-1 text-emerald-300/90">
                                    <span className="font-medium">Expected Outcome:</span> {p.expectedOutcome}
                                  </p>
                                )}
                                {p.rootCauseAddressed && (
                                  <p className="mt-1 text-slate-400">
                                    <span className="font-medium text-slate-300">Root Cause Addressed:</span>{' '}
                                    {p.rootCauseAddressed}
                                  </p>
                                )}
                              </div>

                              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                <div className="rounded border border-border bg-panel/40 p-3">
                                  <div className="mb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                                    Implementation Plan & Verified Files
                                  </div>
                                  <ol className="list-decimal space-y-1 pl-4 text-slate-300">
                                    {(p.implementationSteps || []).map((step, i) => (
                                      <li key={i}>{step}</li>
                                    ))}
                                  </ol>
                                  {(p.affectedFiles?.length > 0 || p.affectedComponents?.length > 0) && (
                                    <div className="mt-2.5 flex flex-wrap gap-1">
                                      {(p.affectedFiles?.length ? p.affectedFiles : p.affectedComponents).map((file) => (
                                        <span
                                          key={file}
                                          className="rounded border border-border bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-slate-300"
                                        >
                                          {file}
                                        </span>
                                      ))}
                                    </div>
                                  )}
                                  {p.testingStrategy && (
                                    <p className="mt-2 text-[11px] text-slate-400">
                                      <span className="font-medium text-slate-300">Testing Strategy:</span> {p.testingStrategy}
                                    </p>
                                  )}
                                </div>

                                <div className="space-y-2.5 rounded border border-border bg-panel/40 p-3">
                                  <div>
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-emerald-300">
                                      Benefits / Pros
                                    </div>
                                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-300">
                                      {pros.map((item, i) => (
                                        <li key={i}>{item}</li>
                                      ))}
                                    </ul>
                                  </div>
                                  <div>
                                    <div className="text-[11px] font-semibold uppercase tracking-wider text-amber-300">
                                      Trade-offs & Limitations
                                    </div>
                                    {tradeOffNote && <p className="mt-1 text-slate-300">{tradeOffNote}</p>}
                                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-slate-300">
                                      {cons.map((item, i) => (
                                        <li key={i}>{item}</li>
                                      ))}
                                      {(p.limitations || []).map((item, i) => (
                                        <li key={`lim-${i}`}>{item}</li>
                                      ))}
                                    </ul>
                                  </div>
                                </div>
                              </div>

                              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                                <div className="rounded border border-border bg-canvas/70 p-2.5">
                                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                    Assumptions & Prerequisites
                                  </div>
                                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-slate-300">
                                    {(p.assumptions || []).map((a, i) => (
                                      <li key={`a-${i}`}>{a}</li>
                                    ))}
                                    {(p.prerequisites || []).map((pre, i) => (
                                      <li key={`pre-${i}`}>Prereq: {pre}</li>
                                    ))}
                                  </ul>
                                </div>
                                <div className="rounded border border-border bg-canvas/70 p-2.5">
                                  <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                                    Validation Notes & Impact Profile
                                  </div>
                                  <p className="mt-1 text-[11px] text-slate-300">
                                    Maintainability: <span className="font-mono">{p.maintainabilityImpact || '—'}</span> · Scalability:{' '}
                                    <span className="font-mono">{p.scalabilityImpact || '—'}</span> · Security:{' '}
                                    <span className="font-mono">{p.securityImpact || '—'}</span>
                                  </p>
                                  {(p.validationNotes || []).length > 0 && (
                                    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] text-slate-400">
                                      {p.validationNotes.map((note, i) => (
                                        <li key={i}>{note}</li>
                                      ))}
                                    </ul>
                                  )}
                                </div>
                              </div>

                              {/* Human Selection / Rejection Controls */}
                              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-3">
                                <div className="text-[11px] text-slate-400">
                                  {p.status === 'SELECTED' ? (
                                    <span className="text-emerald-300">
                                      Selected for downstream planning ({p.selectedAt ? new Date(p.selectedAt).toLocaleString() : 'recorded'}). No automatic code changes triggered.
                                    </span>
                                  ) : p.status === 'REJECTED' ? (
                                    <span className="text-rose-300">Rejected: {p.rejectedReason || 'Declined by engineer'}</span>
                                  ) : (
                                    <span>Human decision required before downstream build phases.</span>
                                  )}
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                  {p.status === 'SELECTED' && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => handleStartImplementation(p.id)}
                                        disabled={!!busyAction}
                                        className="rounded border border-cyan-500/40 bg-cyan-600/25 px-3 py-1.5 text-xs font-medium text-cyan-100 hover:bg-cyan-600/35 disabled:opacity-50"
                                      >
                                        {busyAction === `implement_${p.id}`
                                          ? 'Running Autonomous Coding Agent...'
                                          : 'Start Coding Implementation'}
                                      </button>
                                      <Link
                                        href="/tasks"
                                        className="rounded border border-border bg-panel px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-slate-800"
                                      >
                                        Open Engineering Tasks
                                      </Link>
                                    </>
                                  )}
                                  {!isDecided && p.status !== 'REJECTED' && (
                                    <>
                                      <input
                                        type="text"
                                        placeholder="Optional rejection reason..."
                                        value={rejectReasonById[p.id] || ''}
                                        onChange={(e) =>
                                          setRejectReasonById((prev) => ({ ...prev, [p.id]: e.target.value }))
                                        }
                                        className="rounded border border-border bg-panel px-2.5 py-1 text-xs text-slate-200 placeholder:text-slate-500"
                                      />
                                      <button
                                        type="button"
                                        onClick={() => handleRejectSolution(p.id)}
                                        disabled={!!busyAction}
                                        className="rounded border border-rose-500/40 bg-rose-500/15 px-3 py-1.5 text-xs font-medium text-rose-200 hover:bg-rose-500/25 disabled:opacity-50"
                                      >
                                        Reject Solution
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => handleSelectSolution(p.id)}
                                        disabled={!!busyAction}
                                        className="rounded border border-emerald-500/40 bg-emerald-500/20 px-3 py-1.5 text-xs font-medium text-emerald-100 hover:bg-emerald-500/30 disabled:opacity-50"
                                      >
                                        Select Solution
                                      </button>
                                    </>
                                  )}
                                </div>
                              </div>
                            </div>
                          </Card>
                        );
                      })}
                    </div>
                  )}
                </>
              )}

              {activeTab === 'compare' && (
                <Card
                  title="Multi-Dimensional Solution Comparison Matrix"
                  subtitle={`Version v${comparisonPayload?.version || 1} candidate ranking`}
                >
                  {!(comparisonPayload?.matrix || []).length ? (
                    <EmptyState
                      icon={Scale}
                      title="No comparison matrix yet"
                      description="Explore solutions on an accepted suggestion to compare trade-offs side by side."
                    />
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-border text-[11px] uppercase tracking-wider text-slate-400">
                            <th className="py-2 pr-3">Proposal</th>
                            <th className="px-2 py-2">Validation</th>
                            <th className="px-2 py-2">Confidence</th>
                            <th className="px-2 py-2">Effort</th>
                            <th className="px-2 py-2">Imp. Risk</th>
                            <th className="px-2 py-2">Regr. Risk</th>
                            <th className="px-2 py-2">Security</th>
                            <th className="px-2 py-2">Score</th>
                            <th className="pl-2 py-2">Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(comparisonPayload?.matrix || []).map((row) => (
                            <tr key={row.id} className="border-b border-border/60 text-slate-200">
                              <td className="py-2.5 pr-3 font-medium">
                                {row.title}
                                {row.isRecommended && (
                                  <span className="ml-2 rounded border border-emerald-500/40 bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                                    REC
                                  </span>
                                )}
                              </td>
                              <td className="px-2 py-2.5">
                                <ValidationBadge status={row.validationStatus} />
                              </td>
                              <td className="px-2 py-2.5 font-mono">{Math.round((row.confidenceScore ?? 0) * 100)}%</td>
                              <td className="px-2 py-2.5 font-mono">{row.estimatedEffort}</td>
                              <td className="px-2 py-2.5 font-mono">{row.implementationRisk}</td>
                              <td className="px-2 py-2.5 font-mono">{row.regressionRisk}</td>
                              <td className="px-2 py-2.5 font-mono">{row.securityImpact}</td>
                              <td className="px-2 py-2.5 font-mono font-semibold text-blue-300">
                                {(row.comparisonScore ?? 0).toFixed(1)}
                              </td>
                              <td className="pl-2 py-2.5">
                                <StatusBadge status={row.status} />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Card>
              )}

              {activeTab === 'history' && (
                <Card
                  title="Project Solution Proposal History"
                  subtitle="Versioned audit trail of explored, recommended, selected, and rejected solution architectures"
                >
                  {!historyItems.length ? (
                    <EmptyState
                      icon={History}
                      title="No solution history yet"
                      description="Explored proposals across project suggestions will appear here."
                    />
                  ) : (
                    <div className="space-y-2">
                      {historyItems.map((item) => (
                        <div
                          key={item.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded border border-border bg-panel/40 px-3 py-2.5 text-xs"
                        >
                          <div>
                            <div className="font-medium text-slate-100">
                              {item.title}{' '}
                              <span className="font-mono text-[11px] text-slate-400">
                                (v{item.version} · {item.category})
                              </span>
                            </div>
                            <div className="mt-0.5 text-[11px] text-slate-400">
                              Suggestion: {item.suggestion?.problemStatement || item.suggestionId}
                            </div>
                          </div>
                          <div className="flex items-center gap-2">
                            <ValidationBadge status={item.validationStatus} />
                            <StatusBadge status={item.status} />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
