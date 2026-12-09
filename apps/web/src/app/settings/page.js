'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card } from '@/components/ui/Primitives';

export default function SettingsPage() {
  const { activeOrg, activeOrgId, refreshAll } = useAuth();
  const [retentionDays, setRetentionDays] = useState(90);
  const [allowExternalLlm, setAllowExternalLlm] = useState(true);
  const [members, setMembers] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [message, setMessage] = useState('');

  useEffect(() => {
    if (!activeOrgId) return;
    if (activeOrg) {
      setRetentionDays(activeOrg.retentionDays ?? 90);
      setAllowExternalLlm(activeOrg.allowExternalLlm ?? true);
    }
    api.getOrgMembers(activeOrgId).then(setMembers).catch(() => setMembers([]));
    api.getAuditLogs(activeOrgId).then(setAuditLogs).catch(() => setAuditLogs([]));
  }, [activeOrgId, activeOrg]);

  async function savePolicy(e) {
    e.preventDefault();
    await api.updateOrganization(activeOrgId, {
      retentionDays: Number(retentionDays),
      allowExternalLlm,
    });
    await refreshAll();
    setMessage('Organization governance and privacy policy updated.');
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-100">Organization Governance & Security Settings</h1>
        <p className="text-xs text-slate-400">
          Configure data retention, external LLM egress policies, RBAC memberships, and inspect immutable audit logs.
        </p>
      </div>

      {message && <div className="rounded border border-emerald-500/40 bg-emerald-500/10 p-3 text-xs text-emerald-300">{message}</div>}

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Card title="Privacy & Model Egress Controls">
          <form onSubmit={savePolicy} className="space-y-4 text-xs">
            <div>
              <label className="block text-slate-300">Data Retention (Days)</label>
              <input
                type="number"
                min={7}
                max={3650}
                value={retentionDays}
                onChange={(e) => setRetentionDays(e.target.value)}
                className="mt-1 w-40 rounded border border-border bg-panel px-3 py-1.5 font-mono text-slate-100"
              />
            </div>
            <label className="flex items-center gap-2 text-slate-300">
              <input
                type="checkbox"
                checked={allowExternalLlm}
                onChange={(e) => setAllowExternalLlm(e.target.checked)}
                className="rounded border-border bg-panel"
              />
              Allow external LLM providers (disable to restrict to local/self-hosted models & deterministic analyzers)
            </label>
            <button type="submit" className="rounded bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-500">
              Save Governance Policy
            </button>
          </form>
        </Card>

        <Card title="Organization Members & RBAC">
          <div className="space-y-2 text-xs">
            {members.map((m) => (
              <div key={m.id} className="flex items-center justify-between rounded bg-panel px-3 py-2">
                <span>
                  {m.user?.fullName} <span className="text-slate-500">({m.user?.email})</span>
                </span>
                <span className="font-mono text-cyan-300">{m.role}</span>
              </div>
            ))}
          </div>
        </Card>
      </div>

      <Card title="Audit Trail" subtitle="Latest 100 organization security & engineering events">
        <div className="max-h-64 space-y-1.5 overflow-y-auto font-mono text-[11px]">
          {auditLogs.map((log) => (
            <div key={log.id} className="flex items-center justify-between rounded bg-panel px-3 py-1.5">
              <span className="text-slate-200">
                {log.action} · <span className="text-slate-400">{log.resourceType}</span>
              </span>
              <span className="text-slate-500">{new Date(log.createdAt).toLocaleString()}</span>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}
