'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import { Card, EmptyState, StatusBadge } from '@/components/ui/Primitives';

export default function ProductIntelligencePage() {
  const { activeProjectId } = useAuth();
  const [integrations, setIntegrations] = useState([]);
  const [uxFindings, setUxFindings] = useState([]);

  useEffect(() => {
    api.getIntegrations().then(setIntegrations).catch(() => setIntegrations([]));
    if (activeProjectId) {
      api
        .getFindings(activeProjectId, { sourceModule: 'PRODUCT_UX' })
        .then(setUxFindings)
        .catch(() => setUxFindings([]));
    }
  }, [activeProjectId]);

  const posthog = integrations.find((i) => i.provider === 'POSTHOG');

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-lg font-semibold text-slate-100">Product & UX Intelligence</h1>
        <p className="text-xs text-slate-400">
          Correlate PostHog user journeys, funnel drop-offs, and session errors with frontend components and API latency.
        </p>
      </div>

      <Card
        title="PostHog Analytics Integration"
        action={posthog ? <StatusBadge status={posthog.status} /> : null}
      >
        {!posthog ? (
          <EmptyState
            icon={Sparkles}
            title="PostHog not connected"
            description="Connect PostHog in Integrations to correlate real user funnel drop-offs with backend latency and UI errors."
            action={
              <Link
                href="/integrations"
                className="rounded-md bg-blue-600 px-3.5 py-2 text-xs font-medium text-white hover:bg-blue-500"
              >
                Configure PostHog Integration
              </Link>
            }
          />
        ) : (
          <div className="text-xs text-slate-300">
            Connected: <span className="font-mono text-cyan-300">{posthog.displayName}</span>. Use AI Agents to run
            cross-module Product Intelligence investigations.
          </div>
        )}
      </Card>

      {uxFindings.length > 0 && (
        <Card title="Correlated Product & UX Findings">
          <div className="space-y-2 text-xs">
            {uxFindings.map((f) => (
              <div key={f.id} className="rounded border border-border bg-panel p-3">
                <div className="font-semibold text-slate-100">{f.title}</div>
                <p className="mt-1 text-slate-400">{f.description}</p>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
