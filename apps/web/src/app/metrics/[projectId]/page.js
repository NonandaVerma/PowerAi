'use client';

import { useParams } from 'next/navigation';
import MetricsWorkspace from '@/components/metrics/MetricsWorkspace';

export default function ProjectMetricsPage() {
  const params = useParams();
  return <MetricsWorkspace explicitProjectId={params?.projectId || null} />;
}
