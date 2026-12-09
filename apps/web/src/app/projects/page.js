'use client';

import { useState } from 'react';
import Link from 'next/link';
import { Database, GitBranch, Play, Plus, Sparkles } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, StatusBadge } from '@/components/ui/Primitives';

export default function ProjectsPage() {
  const { projects, activeProjectId, setActiveProjectId, refreshProjects } = useAuth();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [autonomyLevel, setAutonomyLevel] = useState(3);
  const [cloneUrl, setCloneUrl] = useState('');
  const [provider, setProvider] = useState('GITHUB');
  const [branch, setBranch] = useState('main');
  const [githubRepos, setGithubRepos] = useState([]);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function handleCreateProject(e) {
    e.preventDefault();
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const created = await api.createProject({ name, description, autonomyLevel: Number(autonomyLevel) });
      setName('');
      setDescription('');
      await refreshProjects();
      setActiveProjectId(created.id);
      setMessage(`Created project "${created.name}".`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleLinkRepo(e) {
    e.preventDefault();
    if (!activeProjectId) return;
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const repo = await api.linkRepository(activeProjectId, {
        provider,
        cloneUrl,
        defaultBranch: branch,
      });
      setCloneUrl('');
      await refreshProjects();
      setMessage(`Linked repository ${repo.fullName}. Click "Run Full Analysis" to build its profile.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function handleBrowseGithub() {
    if (!activeProjectId) return;
    setError('');
    try {
      const list = await api.browseGithubRepos(activeProjectId);
      setGithubRepos(list);
    } catch (err) {
      setError(err.message);
    }
  }

  async function handleAnalyze(projectId) {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      const profile = await api.analyzeProject(projectId);
      await refreshProjects();
      setMessage(`Analysis complete (${profile.architectureType}). Inspect Application Intelligence for the full graph.`);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Projects & Repository Ingestion</h1>
          <p className="text-xs text-slate-400">
            Create isolated application workspaces, discover project data sources, connect repositories, and trigger architecture discovery.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/projects/new/sources"
            className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500"
          >
            <Sparkles className="h-3.5 w-3.5" /> Guided Onboarding & Sources
          </Link>
          {activeProjectId && (
            <Link
              href={`/projects/${activeProjectId}/data-sources`}
              className="inline-flex items-center gap-1.5 rounded-md border border-border bg-panel px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
            >
              <Database className="h-3.5 w-3.5" /> Data Sources Profile
            </Link>
          )}
        </div>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}
      {message && (
        <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>
      )}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Create Project Workspace" subtitle="Isolated per organization with configurable autonomy level">
          <form onSubmit={handleCreateProject} className="space-y-3">
            <input
              type="text"
              required
              placeholder="Project Name (e.g. Storefront Web + API)"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="w-full rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
            />
            <textarea
              rows={2}
              placeholder="System description or business domain..."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className="w-full rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
            />
            <div className="flex items-center justify-between gap-3">
              <select
                value={autonomyLevel}
                onChange={(e) => setAutonomyLevel(e.target.value)}
                className="flex-1 rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
              >
                <option value={1}>Level 1 — Analysis Only</option>
                <option value={2}>Level 2 — Recommendations</option>
                <option value={3}>Level 3 — Sandbox + PR Approval Gate (Default)</option>
                <option value={4}>Level 4 — Policy Auto-Merge</option>
              </select>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Create Project
              </button>
            </div>
          </form>
        </Card>

        <Card title="Connect Repository to Active Project" subtitle="Link a GitHub HTTPS URL or local workspace path">
          <form onSubmit={handleLinkRepo} className="space-y-3">
            <div className="grid grid-cols-3 gap-2">
              <select
                value={provider}
                onChange={(e) => setProvider(e.target.value)}
                className="rounded border border-border bg-panel px-3 py-2 text-xs text-slate-100"
              >
                <option value="GITHUB">GitHub</option>
                <option value="LOCAL">Local Path</option>
              </select>
              <input
                type="text"
                required
                placeholder={provider === 'LOCAL' ? 'D:/path/to/repo' : 'https://github.com/org/repo.git'}
                value={cloneUrl}
                onChange={(e) => setCloneUrl(e.target.value)}
                className="col-span-2 rounded border border-border bg-panel px-3 py-2 font-mono text-xs text-slate-100"
              />
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={branch}
                onChange={(e) => setBranch(e.target.value)}
                placeholder="main"
                className="w-32 rounded border border-border bg-panel px-3 py-2 font-mono text-xs text-slate-100"
              />
              <button
                type="submit"
                disabled={busy || !activeProjectId}
                className="inline-flex items-center gap-1.5 rounded-md bg-cyan-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-cyan-500 disabled:opacity-50"
              >
                <GitBranch className="h-3.5 w-3.5" /> Link Repository
              </button>
              <button
                type="button"
                onClick={handleBrowseGithub}
                disabled={!activeProjectId}
                className="rounded-md border border-border bg-panel px-3 py-2 text-xs text-slate-200 hover:bg-slate-800"
              >
                Browse GitHub
              </button>
            </div>
          </form>

          {githubRepos.length > 0 && (
            <div className="mt-3 max-h-36 space-y-1 overflow-y-auto border-t border-border pt-2">
              {githubRepos.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    setProvider('GITHUB');
                    setCloneUrl(r.cloneUrl);
                    setBranch(r.defaultBranch || 'main');
                  }}
                  className="flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs hover:bg-panel"
                >
                  <span className="font-mono text-slate-200">{r.fullName}</span>
                  <span className="text-[11px] text-slate-500">{r.language || 'Unknown'}</span>
                </button>
              ))}
            </div>
          )}
        </Card>
      </div>

      <Card title="Organization Projects">
        <div className="divide-y divide-border">
          {projects.map((p) => (
            <div key={p.id} className="flex flex-wrap items-center justify-between gap-4 py-3">
              <div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => setActiveProjectId(p.id)}
                    className={`text-sm font-medium ${
                      p.id === activeProjectId ? 'text-blue-400' : 'text-slate-100 hover:text-blue-300'
                    }`}
                  >
                    {p.name}
                  </button>
                  <StatusBadge status={p.repositories?.[0]?.syncStatus || p.status} />
                  <StatusBadge status={p.analysisMode || 'SOURCE_CODE_ONLY'} />
                </div>
                <div className="mt-1 font-mono text-[11px] text-slate-400">
                  {p.repositories?.length
                    ? p.repositories.map((r) => `${r.fullName} (${r.defaultBranch})`).join(', ')
                    : 'No repository linked'}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Link
                  href={`/projects/${p.id}/knowledge`}
                  className="rounded-md border border-blue-500/30 bg-blue-600/10 px-3 py-1.5 text-xs text-blue-300 hover:bg-blue-600/20"
                >
                  Knowledge & Memory
                </Link>
                <Link
                  href={`/projects/${p.id}/data-sources`}
                  className="rounded-md border border-border bg-panel px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  Data Sources
                </Link>
                <Link
                  href={`/projects/new/sources?projectId=${p.id}`}
                  className="rounded-md border border-border bg-panel px-3 py-1.5 text-xs text-slate-200 hover:bg-slate-800"
                >
                  Onboarding
                </Link>
                <button
                  onClick={() => handleAnalyze(p.id)}
                  disabled={busy || !p.repositories?.length}
                  className="inline-flex items-center gap-1.5 rounded-md bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-500 disabled:opacity-40"
                >
                  <Play className="h-3.5 w-3.5" /> Run Full Analysis
                </button>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
