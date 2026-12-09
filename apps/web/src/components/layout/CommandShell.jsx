'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  Activity,
  BarChart3,
  Bot,
  Boxes,
  ClipboardCheck,
  Code2,
  Cpu,
  FolderGit2,
  Inbox,
  LayoutDashboard,
  Lightbulb,
  ListChecks,
  LogOut,
  Network,
  Plug,
  Repeat,
  Settings,
  ShieldAlert,
  Sparkles,
  TestTube2,
  TrendingUp,
} from 'lucide-react';
import { useAuth } from '@/lib/auth-context';

const NAV_ITEMS = [
  { href: '/', label: 'Overview', icon: LayoutDashboard },
  { href: '/projects', label: 'Projects', icon: FolderGit2 },
  { href: '/intelligence', label: 'Application Intelligence', icon: Boxes },
  { href: '/code-intelligence', label: 'Code Intelligence', icon: Code2 },
  { href: '/observability', label: 'Observability', icon: Activity },
  { href: '/testing', label: 'Quality & Testing', icon: TestTube2 },
  { href: '/security', label: 'Security', icon: ShieldAlert },
  { href: '/product', label: 'Product Intelligence', icon: Sparkles },
  { href: '/agents', label: 'AI Agents', icon: Bot },
  { href: '/loops', label: 'Improvement Loops', icon: Repeat },
  { href: '/suggestions', label: 'Suggestions & Solutions', icon: Lightbulb },
  { href: '/tasks', label: 'Engineering Tasks', icon: ListChecks },
  { href: '/approvals', label: 'Approval Inbox', icon: Inbox },
  { href: '/metrics', label: 'Metrics Explorer', icon: BarChart3 },
  { href: '/reflections', label: 'Reflection Center', icon: ClipboardCheck },
  { href: '/improvements', label: 'Improvements', icon: TrendingUp },
  { href: '/integrations', label: 'Integrations', icon: Plug },
  { href: '/settings', label: 'Settings', icon: Settings },
];

export function CommandShell({ children }) {
  const pathname = usePathname();
  const router = useRouter();
  const {
    user,
    loading,
    organizations,
    activeOrgId,
    switchOrg,
    projects,
    activeProjectId,
    setActiveProjectId,
    logout,
    wsStatus,
  } = useAuth();

  if (pathname === '/login' || pathname === '/register') {
    return <div className="min-h-screen bg-canvas">{children}</div>;
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-canvas text-sm text-slate-400">
        Initializing PowerAI Engineering Command Center...
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-canvas px-4 text-center">
        <div className="mb-4 flex items-center gap-2 text-blue-400">
          <Cpu className="h-7 w-7" />
          <span className="font-mono text-xl font-semibold tracking-tight text-slate-100">PowerAI</span>
        </div>
        <h1 className="text-lg font-semibold text-slate-100">Software Engineering & Lifecycle Intelligence</h1>
        <p className="mt-2 max-w-md text-xs text-slate-400">
          Sign in to connect repositories, inspect knowledge graphs, orchestrate specialized engineering agents,
          and manage isolated autonomous engineering workflows.
        </p>
        <div className="mt-6 flex gap-3">
          <Link
            href="/login"
            className="rounded-md bg-blue-600 px-4 py-2 text-xs font-medium text-white hover:bg-blue-500"
          >
            Sign In
          </Link>
          <Link
            href="/register"
            className="rounded-md border border-border bg-surface px-4 py-2 text-xs font-medium text-slate-200 hover:bg-panel"
          >
            Create Workspace
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-canvas text-slate-200">
      {/* Left Engineering Sidebar */}
      <aside className="flex w-64 shrink-0 flex-col border-r border-border bg-surface">
        <div className="flex h-14 items-center gap-2.5 border-b border-border px-4">
          <div className="flex h-7 w-7 items-center justify-center rounded-md bg-blue-600/20 text-blue-400">
            <Cpu className="h-4 w-4" />
          </div>
          <div>
            <div className="font-mono text-sm font-semibold tracking-tight text-slate-100">PowerAI</div>
            <div className="text-[10px] uppercase tracking-widest text-slate-500">Lifecycle Engine</div>
          </div>
        </div>

        <nav className="flex-1 space-y-0.5 overflow-y-auto px-2.5 py-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href || (item.href !== '/' && pathname.startsWith(item.href));
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors ${
                  active
                    ? 'bg-blue-600/15 text-blue-300'
                    : 'text-slate-400 hover:bg-panel hover:text-slate-200'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.label}</span>
              </Link>
            );
          })}
          {activeProjectId && (
            <Link
              href={`/projects/${activeProjectId}/knowledge`}
              className={`flex items-center gap-2.5 rounded-md px-2.5 py-2 text-xs font-medium transition-colors ${
                pathname.includes('/knowledge')
                  ? 'bg-blue-600/15 text-blue-300'
                  : 'text-slate-400 hover:bg-panel hover:text-slate-200'
              }`}
            >
              <Network className="h-4 w-4 shrink-0" />
              <span className="truncate">Knowledge & Memory</span>
            </Link>
          )}
        </nav>

        <div className="border-t border-border p-3">
          <div className="flex items-center justify-between text-xs">
            <div className="truncate">
              <div className="font-medium text-slate-200">{user.fullName}</div>
              <div className="truncate text-[11px] text-slate-500">{user.email}</div>
            </div>
            <button
              onClick={() => {
                logout();
                router.push('/login');
              }}
              title="Sign out"
              className="rounded p-1.5 text-slate-400 hover:bg-panel hover:text-rose-400"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Command Workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-14 items-center justify-between border-b border-border bg-surface/80 px-6">
          <div className="flex items-center gap-3">
            <label className="text-[11px] uppercase tracking-wider text-slate-500">Org</label>
            <select
              value={activeOrgId || ''}
              onChange={(e) => switchOrg(e.target.value)}
              className="rounded border border-border bg-panel px-2.5 py-1 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id}>
                  {org.name} ({org.role})
                </option>
              ))}
            </select>

            <label className="ml-2 text-[11px] uppercase tracking-wider text-slate-500">Project</label>
            <select
              value={activeProjectId || ''}
              onChange={(e) => setActiveProjectId(e.target.value)}
              className="rounded border border-border bg-panel px-2.5 py-1 text-xs text-slate-200 focus:border-blue-500 focus:outline-none"
            >
              {projects.length === 0 ? (
                <option value="">No projects yet</option>
              ) : (
                projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))
              )}
            </select>
          </div>

          <div className="flex items-center gap-3 text-xs">
            <span className="flex items-center gap-1.5 rounded-full border border-border bg-panel px-2.5 py-1 font-mono text-[11px] text-slate-300">
              <span
                className={`h-2 w-2 rounded-full ${
                  wsStatus === 'connected' ? 'bg-emerald-400' : 'bg-amber-400'
                }`}
              />
              {wsStatus === 'connected' ? 'Live Telemetry' : 'Stream Standby'}
            </span>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6">{children}</main>
      </div>
    </div>
  );
}
