'use client';

export function Card({ title, subtitle, action, children, className = '' }) {
  return (
    <section className={`rounded-lg border border-border bg-surface p-5 ${className}`}>
      {(title || action) && (
        <header className="mb-4 flex items-start justify-between gap-4">
          <div>
            {title && <h2 className="text-sm font-semibold tracking-tight text-slate-100">{title}</h2>}
            {subtitle && <p className="mt-0.5 text-xs text-slate-400">{subtitle}</p>}
          </div>
          {action && <div className="shrink-0">{action}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

export function StatCard({ label, value, hint, tone = 'default' }) {
  const toneRing = {
    default: 'border-border',
    info: 'border-blue-500/30',
    success: 'border-emerald-500/30',
    warning: 'border-amber-500/30',
    danger: 'border-rose-500/30',
  }[tone];

  return (
    <div className={`rounded-lg border ${toneRing} bg-surface px-4 py-3.5`}>
      <div className="text-[11px] font-medium uppercase tracking-wider text-slate-400">{label}</div>
      <div className="mt-1.5 font-mono text-2xl font-semibold text-slate-100">
        {value === null || value === undefined ? '—' : value}
      </div>
      {hint && <div className="mt-1 text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

export function SeverityBadge({ severity }) {
  const styles = {
    CRITICAL: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    HIGH: 'border-orange-500/40 bg-orange-500/15 text-orange-300',
    MEDIUM: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    LOW: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
    INFO: 'border-slate-600 bg-slate-800 text-slate-300',
  }[severity] || 'border-slate-700 bg-slate-800 text-slate-300';

  return (
    <span className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-medium ${styles}`}>
      {severity}
    </span>
  );
}

export function StatusBadge({ status }) {
  const styles = {
    CONNECTED: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    HEALTHY: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    PROCESSED: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    READY: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    COMPLETED: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    AVAILABLE: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    HYBRID: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    CONNECTED_DATA: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
    SOURCE_CODE_ONLY: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
    FIXTURE_BACKED: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
    PARTIALLY_AVAILABLE: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    STALE: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    SELECTED: 'border-indigo-500/40 bg-indigo-500/15 text-indigo-300',
    NOT_SELECTED: 'border-slate-700 bg-slate-900 text-slate-500',
    UNSUPPORTED: 'border-slate-700 bg-slate-900 text-slate-500',
    PRODUCT_IMPACT_UNVERIFIED: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    PASSED: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    APPROVED: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    SUCCESSFUL: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
    FIXTURE_HEALTHY: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
    CONFIGURED: 'border-sky-500/40 bg-sky-500/15 text-sky-300',
    CONNECTING: 'border-blue-500/40 bg-blue-500/15 text-blue-300',
    PR_OPENED: 'border-cyan-500/40 bg-cyan-500/15 text-cyan-300',
    RUNNING: 'border-blue-500/40 bg-blue-500/15 text-blue-300',
    SYNCING: 'border-blue-500/40 bg-blue-500/15 text-blue-300',
    DEGRADED: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    RATE_LIMITED: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    RETRY_SCHEDULED: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    AWAITING_APPROVAL: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    PENDING: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    OPEN: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    NOT_CONFIGURED: 'border-slate-600 bg-slate-800/80 text-slate-400',
    NOT_STARTED: 'border-slate-700 bg-slate-900 text-slate-500',
    SKIPPED: 'border-slate-600 bg-slate-800/60 text-slate-400',
    ARCHIVED: 'border-slate-700 bg-slate-900 text-slate-500',
    PAUSED: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    COOLDOWN: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
    BUDGET_LIMITED: 'border-orange-500/40 bg-orange-500/15 text-orange-300',
    DISCONNECTED: 'border-slate-600 bg-slate-800/80 text-slate-400',
    FAILED: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    PERMANENTLY_FAILED: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    INVALID_SIGNATURE: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    BLOCKED: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    ERROR: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
    REJECTED: 'border-rose-500/40 bg-rose-500/15 text-rose-300',
  }[status] || 'border-slate-700 bg-slate-800 text-slate-300';

  return (
    <span className={`inline-flex items-center rounded border px-2 py-0.5 font-mono text-[11px] font-medium ${styles}`}>
      {status}
    </span>
  );
}

export function EmptyState({ icon: Icon, title, description, action }) {
  return (
    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-border bg-panel/40 px-6 py-10 text-center">
      {Icon && <Icon className="mb-3 h-8 w-8 text-slate-500" />}
      <h3 className="text-sm font-medium text-slate-200">{title}</h3>
      <p className="mt-1 max-w-md text-xs text-slate-400">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function DiffViewer({ diffPatch, filePath }) {
  const lines = (diffPatch || '').split('\n');
  return (
    <div className="overflow-hidden rounded-md border border-border bg-canvas font-mono text-xs">
      <div className="border-b border-border bg-panel px-3 py-1.5 text-slate-300">{filePath}</div>
      <pre className="max-h-72 overflow-auto p-3 leading-relaxed">
        {lines.map((line, idx) => {
          let cls = 'text-slate-300';
          if (line.startsWith('+') && !line.startsWith('+++')) cls = 'bg-emerald-500/10 text-emerald-300';
          else if (line.startsWith('-') && !line.startsWith('---')) cls = 'bg-rose-500/10 text-rose-300';
          else if (line.startsWith('@@')) cls = 'text-cyan-400';
          return (
            <div key={idx} className={cls}>
              {line || ' '}
            </div>
          );
        })}
      </pre>
    </div>
  );
}
