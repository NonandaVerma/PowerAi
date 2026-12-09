'use client';

import { useEffect, useState } from 'react';
import { useParams } from 'next/navigation';
import Link from 'next/link';
import { ClipboardCheck } from 'lucide-react';
import { api } from '@/lib/api-client';
import { useAuth } from '@/lib/auth-context';
import ReflectionDetailView from '@/components/reflections/ReflectionDetailView';
import { EmptyState } from '@/components/ui/Primitives';

export default function ReflectionDetailPage() {
  const params = useParams();
  const { activeProjectId } = useAuth();
  const [report, setReport] = useState(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!activeProjectId || !params?.reflectionId) return;
    api
      .getReflectionDetail(activeProjectId, params.reflectionId)
      .then(setReport)
      .catch((err) => setError(err.message));
  }, [activeProjectId, params?.reflectionId]);

  if (!activeProjectId) {
    return (
      <EmptyState
        icon={ClipboardCheck}
        title="No project selected"
        description="Select a project to inspect reflection reports."
      />
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <Link href="/reflections" className="text-xs text-blue-400 hover:underline">
          ← Back to Reflection Center
        </Link>
      </div>
      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-200">{error}</div>}
      {report && <ReflectionDetailView report={report} />}
    </div>
  );
}
