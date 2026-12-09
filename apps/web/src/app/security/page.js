'use client';

import { useEffect, useState } from 'react';
import { ShieldAlert, ShieldCheck } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, SeverityBadge, StatusBadge } from '@/components/ui/Primitives';

export default function SecurityPage() {
  const { activeProjectId } = useAuth();
  const [findings, setFindings] = useState([]);
  const [scanning, setScanning] = useState(false);

  async function load() {
    if (!activeProjectId) return;
    const res = await api.getSecurityFindings(activeProjectId).catch(() => []);
    setFindings(res);
  }

  useEffect(() => {
    load();
  }, [activeProjectId]);

  async function handleScan() {
    setScanning(true);
    try {
      await api.runSecurityScan(activeProjectId);
      await load();
    } finally {
      setScanning(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-lg font-semibold text-slate-100">Security Intelligence</h1>
          <p className="text-xs text-slate-400">
            Secret detection, injection risks, dependency auditing, and auth flow verification.
          </p>
        </div>
        <button
          onClick={handleScan}
          disabled={scanning || !activeProjectId}
          className="inline-flex items-center gap-1.5 rounded bg-rose-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-rose-500 disabled:opacity-50"
        >
          <ShieldCheck className="h-3.5 w-3.5" /> {scanning ? 'Scanning...' : 'Run Security Scan'}
        </button>
      </div>

      {!findings.length ? (
        <EmptyState
          icon={ShieldAlert}
          title="No security findings recorded"
          description="Run a security scan on your linked repository to inspect secrets, injection risks, and misconfigurations."
        />
      ) : (
        <div className="space-y-3">
          {findings.map((f) => (
            <Card
              key={f.id}
              title={f.title}
              subtitle={`${f.scanner} · ${f.filePath || f.affectedComponent}${f.lineNumber ? `:${f.lineNumber}` : ''}`}
              action={
                <div className="flex items-center gap-2">
                  <SeverityBadge severity={f.severity} />
                  <StatusBadge status={f.status} />
                </div>
              }
            >
              <p className="text-xs text-slate-300">{f.description}</p>
              <p className="mt-2 text-xs text-emerald-300">Remediation: {f.remediation}</p>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
