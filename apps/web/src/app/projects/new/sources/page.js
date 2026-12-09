'use client';

import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Database,
  GitBranch,
  Layers,
  Play,
  Plug,
  ShieldCheck,
  SkipForward,
} from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, StatusBadge } from '@/components/ui/Primitives';

const STEPS = [
  { id: 1, label: '1. Project' },
  { id: 2, label: '2. Discover Sources' },
  { id: 3, label: '3. Connect Providers' },
  { id: 4, label: '4. Repository' },
  { id: 5, label: '5. Analyze Structure' },
  { id: 6, label: '6. Context Profile' },
  { id: 7, label: '7. Capabilities' },
];

function OnboardingSourcesInner() {
  const searchParams = useSearchParams();
  const queryProjectId = searchParams?.get('projectId') || '';
  const { activeOrgId, activeProjectId, setActiveProjectId, projects, refreshProjects } = useAuth();

  const [step, setStep] = useState(1);
  const [projectId, setProjectId] = useState(queryProjectId || '');

  // Step 1 create project state
  const [projectName, setProjectName] = useState('');
  const [projectDesc, setProjectDesc] = useState('');
  const [autonomyLevel, setAutonomyLevel] = useState(3);

  // Step 2 catalogue & selections
  const [catalogue, setCatalogue] = useState({ categories: [], providers: [] });
  const [profile, setProfile] = useState(null);
  const [selectedSet, setSelectedSet] = useState(new Set(['GITHUB']));

  // Step 3 provider connection panel state
  const [activeConnectProvider, setActiveConnectProvider] = useState(null);
  const [credToken, setCredToken] = useState('');
  const [cfgFieldA, setCfgFieldA] = useState('');
  const [cfgFieldB, setCfgFieldB] = useState('');
  const [externalProjId, setExternalProjId] = useState('');
  const [environment, setEnvironment] = useState('production');
  const [fixtureMode, setFixtureMode] = useState(false);

  // Step 4 repo linking
  const [repoProvider, setRepoProvider] = useState('GITHUB');
  const [cloneUrl, setCloneUrl] = useState('');
  const [branch, setBranch] = useState('main');

  // Step 5 analysis result
  const [analysisProfile, setAnalysisProfile] = useState(null);

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    const pid = queryProjectId || projectId || activeProjectId;
    if (pid && !projectId) {
      setProjectId(pid);
    }
  }, [queryProjectId, activeProjectId, projectId]);

  const loadData = useCallback(async () => {
    if (!activeOrgId) return;
    try {
      if (projectId) {
        const res = await api.getProjectDataSources(projectId);
        setProfile(res);
        setCatalogue({ categories: res.categories || [], providers: res.providers || [] });
        const nextSel = new Set(
          (res.providers || []).filter((p) => p.isSelected).map((p) => p.provider)
        );
        if (!nextSel.size) nextSel.add('GITHUB');
        setSelectedSet(nextSel);
      } else {
        const cat = await api.getDataSourceCatalogue();
        const cats = (cat.categories || []).map((c) => ({
          ...c,
          providers: (cat.providers || []).filter((p) => p.categoryKey === c.key),
        }));
        setCatalogue({ categories: cats, providers: cat.providers || [] });
      }
    } catch (err) {
      setError(err.message);
    }
  }, [activeOrgId, projectId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleCreateProject(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const created = await api.createProject({
        name: projectName,
        description: projectDesc,
        autonomyLevel: Number(autonomyLevel),
      });
      await refreshProjects();
      setProjectId(created.id);
      setActiveProjectId(created.id);
      setStep(2);
      setMessage(`Created project "${created.name}". Now select data sources (or skip optional providers).`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  function toggleProvider(pid) {
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(pid)) next.delete(pid);
      else next.add(pid);
      return next;
    });
  }

  async function handleSaveSelections(configureLater = false) {
    if (!projectId) {
      setError('Create or select a project first.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await api.saveProjectSourceSelections(projectId, {
        selectedProviders: Array.from(selectedSet),
        skipOptionalProviders: false,
        onboardingStep: configureLater ? 4 : 3,
      });
      setProfile(res);
      setStep(configureLater ? 4 : 3);
      setMessage(
        configureLater
          ? 'Selections saved. Optional connections deferred; continue with repository setup.'
          : 'Data source selections recorded cleanly (Selection is distinct from live Connection).'
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleSkipOptional() {
    if (!projectId) {
      setError('Create or select a project first.');
      return;
    }
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const res = await api.skipOptionalProjectSources(projectId);
      setProfile(res);
      setSelectedSet(new Set(['GITHUB']));
      setStep(4);
      setMessage('Skipped all optional providers. Operating cleanly in Source-Code-Only mode.');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectProvider(e) {
    e.preventDefault();
    if (!projectId || !activeConnectProvider) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const pid = activeConnectProvider.provider;
      const cfg = { fixtureMode };
      if (pid === 'SENTRY') {
        if (cfgFieldA) cfg.orgSlug = cfgFieldA;
        if (cfgFieldB) cfg.projectSlug = cfgFieldB;
      } else if (pid === 'POSTHOG' || pid === 'VERCEL') {
        if (cfgFieldA) cfg.projectId = cfgFieldA;
        if (cfgFieldB && pid === 'POSTHOG') cfg.host = cfgFieldB;
        if (cfgFieldB && pid === 'VERCEL') cfg.teamId = cfgFieldB;
      } else if (pid === 'PROMETHEUS') {
        if (cfgFieldA) cfg.baseUrl = cfgFieldA;
      } else if (pid === 'GITHUB') {
        if (cfgFieldA) cfg.owner = cfgFieldA;
        if (cfgFieldB) cfg.repo = cfgFieldB;
      } else if (pid === 'SLACK') {
        if (cfgFieldA) cfg.defaultChannel = cfgFieldA;
      } else if (pid === 'MCP') {
        if (cfgFieldA) cfg.serverUrl = cfgFieldA;
        cfg.transport = fixtureMode ? 'FIXTURE' : 'HTTP';
      }

      const out = await api.connectProjectDataSource(projectId, {
        provider: pid,
        displayName: `${pid} (${environment})`,
        credentials: credToken ? { token: credToken } : {},
        config: cfg,
        externalProjectId: externalProjId || cfgFieldA || null,
        environment,
        verifyNow: true,
        syncInitialNow: true,
      });
      setProfile(out.profile);
      setCredToken('');
      setActiveConnectProvider(null);
      const verified = out.verification?.verified;
      setMessage(
        verified
          ? `${pid} verified and connected cleanly.`
          : `${pid} saved as ${out.integration?.status || 'NOT_CONFIGURED'} (verification failed or credentials incomplete; other steps remain unblocked).`
      );
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLinkRepository(e) {
    e.preventDefault();
    if (!projectId) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const repo = await api.linkRepository(projectId, {
        provider: repoProvider,
        cloneUrl,
        defaultBranch: branch,
      });
      await refreshProjects();
      await loadData();
      setStep(5);
      setMessage(`Linked repository ${repo.fullName}. Ready for architecture analysis.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleAnalyzeRepo() {
    if (!projectId) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const ap = await api.analyzeProject(projectId);
      setAnalysisProfile(ap);
      const updated = await api.completeProjectOnboarding(projectId, { step: 7 });
      setProfile(updated);
      setStep(6);
      setMessage(`Repository architecture analyzed (${ap.architectureType}). Context profile generated.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const selectedProviders = (profile?.providers || []).filter((p) => p.isSelected && p.provider !== 'GITHUB');

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Project Onboarding & Data Source Discovery</h1>
          <p className="text-xs text-slate-400">
            Select the tools your project uses, connect providers when ready, or continue seamlessly with GitHub source code alone.
          </p>
        </div>
        {projectId && (
          <Link
            href={`/projects/${projectId}/data-sources`}
            className="inline-flex items-center gap-1.5 rounded border border-border bg-panel px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
          >
            <Database className="h-3.5 w-3.5" /> View Project Profile
          </Link>
        )}
      </div>

      {/* Onboarding Stepper */}
      <div className="flex flex-wrap items-center gap-1.5 rounded-lg border border-border bg-surface p-2 text-xs">
        {STEPS.map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => (s.id === 1 || projectId) && setStep(s.id)}
            disabled={s.id > 1 && !projectId}
            className={`rounded px-2.5 py-1.5 font-medium transition ${
              step === s.id
                ? 'bg-blue-600 text-white'
                : s.id < step
                  ? 'bg-emerald-500/15 text-emerald-300'
                  : 'text-slate-400 hover:bg-panel disabled:opacity-40'
            }`}
          >
            {s.label}
          </button>
        ))}
        {profile?.analysisMode && (
          <div className="ml-auto flex items-center gap-2 pr-2">
            <span className="text-[11px] text-slate-400">Mode:</span>
            <StatusBadge status={profile.analysisMode} />
          </div>
        )}
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      {/* STEP 1: Create or Pick Project */}
      {step === 1 && (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          <Card title="Step 1 — Create New Project" subtitle="No integration credentials are required to start.">
            <form onSubmit={handleCreateProject} className="space-y-3 text-xs">
              <input
                type="text"
                required
                placeholder="Project name (e.g. Checkout API & Web)"
                value={projectName}
                onChange={(e) => setProjectName(e.target.value)}
                className="w-full rounded border border-border bg-panel px-3 py-2 text-slate-100"
              />
              <textarea
                rows={2}
                placeholder="Application summary and primary engineering goals..."
                value={projectDesc}
                onChange={(e) => setProjectDesc(e.target.value)}
                className="w-full rounded border border-border bg-panel px-3 py-2 text-slate-100"
              />
              <select
                value={autonomyLevel}
                onChange={(e) => setAutonomyLevel(e.target.value)}
                className="w-full rounded border border-border bg-panel px-3 py-2 text-slate-100"
              >
                <option value={1}>Level 1 — Analysis Only</option>
                <option value={2}>Level 2 — Suggestions & Solutions</option>
                <option value={3}>Level 3 — Sandbox + PR Approval Gate (Default)</option>
                <option value={4}>Level 4 — Policy Auto-Merge</option>
              </select>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500"
              >
                Create & Continue to Data Sources <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </form>
          </Card>

          <Card title="Or Continue Existing Project" subtitle="Resume onboarding or modify sources for an existing workspace.">
            <div className="space-y-2 text-xs">
              {projects.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setProjectId(p.id);
                    setActiveProjectId(p.id);
                    setStep(2);
                  }}
                  className={`flex w-full items-center justify-between rounded border px-3 py-2 text-left transition ${
                    p.id === projectId
                      ? 'border-blue-500 bg-blue-500/10 text-blue-200'
                      : 'border-border bg-panel text-slate-200 hover:bg-slate-800'
                  }`}
                >
                  <div>
                    <div className="font-semibold">{p.name}</div>
                    <div className="text-[11px] text-slate-400">{p.repositories?.length || 0} repos</div>
                  </div>
                  <StatusBadge status={p.analysisMode || 'SOURCE_CODE_ONLY'} />
                </button>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* STEP 2: Category-Based Provider Selection Catalogue */}
      {step === 2 && (
        <div className="space-y-4">
          <Card
            title="Step 2 — Discover & Select Data Sources"
            subtitle="Selecting a provider tells PowerAI what your stack uses. Connection & credentials are completely separate and optional."
            action={
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleSkipOptional}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded border border-border bg-panel px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  <SkipForward className="h-3.5 w-3.5" /> Skip Optional & Continue Source-Code Only
                </button>
                <button
                  type="button"
                  onClick={() => handleSaveSelections(true)}
                  disabled={busy}
                  className="rounded border border-cyan-500/40 bg-cyan-500/15 px-3 py-1.5 text-xs text-cyan-200 hover:bg-cyan-500/25"
                >
                  Save & Configure Later
                </button>
                <button
                  type="button"
                  onClick={() => handleSaveSelections(false)}
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
                >
                  Save & Connect Selected <ArrowRight className="h-3.5 w-3.5" />
                </button>
              </div>
            }
          >
            <div className="space-y-5">
              {(catalogue.categories || []).map((cat) => (
                <div key={cat.key} className="space-y-2">
                  <div className="flex items-center justify-between border-b border-border pb-1.5">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">{cat.name}</h3>
                      <p className="text-[11px] text-slate-400">{cat.description}</p>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {(cat.providers || []).map((p) => {
                      const pid = p.provider || p.providerId;
                      const isSel = selectedSet.has(pid);
                      const statusBadge = p.displayState || (isSel ? 'SELECTED' : 'NOT_SELECTED');
                      return (
                        <div
                          key={pid}
                          className={`rounded-md border p-3.5 text-xs transition ${
                            isSel ? 'border-blue-500/60 bg-blue-500/5' : 'border-border bg-panel'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <label className="flex cursor-pointer items-center gap-2 font-semibold text-slate-100">
                              <input
                                type="checkbox"
                                checked={isSel}
                                onChange={() => toggleProvider(pid)}
                                className="rounded border-border bg-panel"
                              />
                              <span>{p.displayName}</span>
                              {!p.isOptional && (
                                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] text-slate-300">Core</span>
                              )}
                            </label>
                            <StatusBadge status={statusBadge} />
                          </div>
                          <p className="mt-1.5 text-[11px] text-slate-400">{p.description}</p>
                          {p.supportedDataTypes?.length > 0 && (
                            <div className="mt-2 flex flex-wrap gap-1">
                              {p.supportedDataTypes.slice(0, 5).map((dt) => (
                                <span key={dt} className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] text-slate-300">
                                  {dt}
                                </span>
                              ))}
                            </div>
                          )}
                          <div className="mt-2 text-[10px] text-slate-500">
                            Auth: {(p.supportedAuthMethods || []).join(', ')}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}

      {/* STEP 3: Connect Selected Optional Providers (Now or Later) */}
      {step === 3 && (
        <div className="space-y-4">
          <Card
            title="Step 3 — Connect Selected Providers (Optional)"
            subtitle="Authorize PowerAI to fetch live signals for your selected tools, or continue directly to repository connection."
            action={
              <button
                type="button"
                onClick={() => setStep(4)}
                className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
              >
                Continue to Repository <ArrowRight className="h-3.5 w-3.5" />
              </button>
            }
          >
            {!selectedProviders.length ? (
              <div className="rounded border border-border bg-panel p-4 text-xs text-slate-300">
                No optional external providers selected yet. Continue to Step 4 to connect your GitHub repository or add tools later.
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {selectedProviders.map((p) => (
                  <div key={p.provider} className="rounded border border-border bg-panel p-4 text-xs">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-100">{p.displayName}</span>
                      <StatusBadge status={p.displayState} />
                    </div>
                    <p className="mt-1 text-[11px] text-slate-400">{p.documentationGuidance || p.description}</p>
                    <p className="mt-1 font-mono text-[11px] text-slate-400">
                      Evidence: <StatusBadge status={p.evidenceAvailability} />
                    </p>
                    <div className="mt-3 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setActiveConnectProvider(p);
                          setCredToken('');
                          setCfgFieldA('');
                          setCfgFieldB('');
                        }}
                        className="inline-flex items-center gap-1 rounded bg-cyan-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-cyan-500"
                      >
                        <Plug className="h-3.5 w-3.5" /> Configure & Test
                      </button>
                      <button
                        type="button"
                        onClick={() => setStep(4)}
                        className="rounded border border-border px-2.5 py-1.5 text-[11px] text-slate-300 hover:bg-slate-800"
                      >
                        Configure Later
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {activeConnectProvider && (
              <form
                onSubmit={handleConnectProvider}
                className="mt-4 space-y-3 rounded-md border border-cyan-500/40 bg-slate-900/70 p-4 text-xs"
              >
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-cyan-200">
                    Connect {activeConnectProvider.displayName} (AES-256-GCM Encrypted Vault)
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveConnectProvider(null)}
                    className="text-slate-400 hover:text-slate-200"
                  >
                    Close
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  <input
                    type="password"
                    placeholder={`Access Token / API Key (${activeConnectProvider.requiredCredentialTypes?.join(', ')})`}
                    value={credToken}
                    onChange={(e) => setCredToken(e.target.value)}
                    className="rounded border border-border bg-panel px-3 py-2 text-slate-100"
                  />
                  <input
                    type="text"
                    placeholder="External Org/Project/Endpoint (e.g. orgSlug or URL)"
                    value={cfgFieldA}
                    onChange={(e) => setCfgFieldA(e.target.value)}
                    className="rounded border border-border bg-panel px-3 py-2 text-slate-100"
                  />
                  <input
                    type="text"
                    placeholder="Secondary Config (e.g. projectSlug, host, or #channel)"
                    value={cfgFieldB}
                    onChange={(e) => setCfgFieldB(e.target.value)}
                    className="rounded border border-border bg-panel px-3 py-2 text-slate-100"
                  />
                  <input
                    type="text"
                    placeholder="Target Environment (production)"
                    value={environment}
                    onChange={(e) => setEnvironment(e.target.value)}
                    className="rounded border border-border bg-panel px-3 py-2 text-slate-100"
                  />
                </div>
                <label className="flex items-center gap-2 text-slate-300">
                  <input
                    type="checkbox"
                    checked={fixtureMode}
                    onChange={(e) => setFixtureMode(e.target.checked)}
                  />
                  Use deterministic local fixture verification mode (no external SaaS call required)
                </label>
                <button
                  type="submit"
                  disabled={busy}
                  className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-4 py-2 font-medium text-white hover:bg-emerald-500"
                >
                  <ShieldCheck className="h-3.5 w-3.5" /> Save, Verify & Bind to Project
                </button>
              </form>
            )}
          </Card>
        </div>
      )}

      {/* STEP 4: Connect GitHub Repository */}
      {step === 4 && (
        <Card
          title="Step 4 — Connect GitHub or Local Repository"
          subtitle="Source code analysis works cleanly as a standalone mode even when no external telemetry tools are connected."
        >
          <form onSubmit={handleLinkRepository} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 gap-3 md:grid-cols-4">
              <select
                value={repoProvider}
                onChange={(e) => setRepoProvider(e.target.value)}
                className="rounded border border-border bg-panel px-3 py-2 text-slate-100"
              >
                <option value="GITHUB">GitHub Repository</option>
                <option value="LOCAL">Local Repository Path</option>
              </select>
              <input
                type="text"
                required
                placeholder={repoProvider === 'LOCAL' ? 'D:/path/to/repo' : 'https://github.com/org/repo.git'}
                value={cloneUrl}
                onChange={(e) => setCloneUrl(e.target.value)}
                className="md:col-span-2 rounded border border-border bg-panel px-3 py-2 font-mono text-slate-100"
              />
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="main"
                className="rounded border border-border bg-panel px-3 py-2 font-mono text-slate-100"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded bg-cyan-600 px-4 py-2 font-medium text-white hover:bg-cyan-500"
              >
                <GitBranch className="h-3.5 w-3.5" /> Link Repository & Continue
              </button>
              <button
                type="button"
                onClick={() => setStep(5)}
                className="rounded border border-border bg-panel px-3 py-2 text-slate-300 hover:bg-slate-800"
              >
                Already Linked — Continue
              </button>
            </div>
          </form>
        </Card>
      )}

      {/* STEP 5: Analyze Repository Structure */}
      {step === 5 && (
        <Card
          title="Step 5 — Analyze Repository Structure & Architecture"
          subtitle="Builds the ApplicationProfile, dependency graph, and static security/bottleneck findings."
        >
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <button
              type="button"
              onClick={handleAnalyzeRepo}
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded bg-emerald-600 px-4 py-2 font-medium text-white hover:bg-emerald-500"
            >
              <Play className="h-3.5 w-3.5" /> Run Repository Analysis & Build Context Profile
            </button>
            <button
              type="button"
              onClick={() => setStep(6)}
              className="rounded border border-border bg-panel px-3 py-2 text-slate-300 hover:bg-slate-800"
            >
              Skip Analysis & Review Context
            </button>
          </div>
          {analysisProfile && (
            <div className="mt-4 rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-200">
              Analyzed architecture: <span className="font-mono font-semibold">{analysisProfile.architectureType}</span> —{' '}
              {analysisProfile.architectureSummary}
            </div>
          )}
        </Card>
      )}

      {/* STEPS 6 & 7: Context Profile & Available vs Missing Evidence Summary */}
      {(step === 6 || step === 7) && profile && (
        <div className="space-y-4">
          <Card
            title="Steps 6 & 7 — Initial Project Context & Evidence Capabilities"
            subtitle="PowerAI understands exactly which evidence sources are active and what remains unavailable."
            action={
              <Link
                href={`/projects/${projectId}/data-sources`}
                className="inline-flex items-center gap-1.5 rounded bg-blue-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
              >
                Open Full Data Sources Profile <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            }
          >
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 text-xs">
              <div className="rounded border border-emerald-500/30 bg-emerald-500/5 p-3">
                <div className="mb-2 flex items-center gap-1.5 font-semibold text-emerald-300">
                  <CheckCircle2 className="h-4 w-4" /> What PowerAI Can Analyze Right Now
                </div>
                <ul className="space-y-1 text-slate-300">
                  {(profile.whatPowerAICanAnalyze || []).map((item, idx) => (
                    <li key={idx}>• {item}</li>
                  ))}
                </ul>
              </div>
              <div className="rounded border border-amber-500/30 bg-amber-500/5 p-3">
                <div className="mb-2 flex items-center gap-1.5 font-semibold text-amber-300">
                  <AlertTriangle className="h-4 w-4" /> Unavailable Evidence & Hypotheses Caveat
                </div>
                <ul className="space-y-1 text-slate-300">
                  {(profile.missingContext || []).map((item, idx) => (
                    <li key={idx}>• {item}</li>
                  ))}
                </ul>
              </div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}

export default function ProjectOnboardingSourcesPage() {
  return (
    <Suspense fallback={<p className="text-xs text-slate-400">Loading project onboarding workflow...</p>}>
      <OnboardingSourcesInner />
    </Suspense>
  );
}
