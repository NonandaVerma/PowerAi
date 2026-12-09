import { getWorkerPrisma } from '../services/db';

export async function evaluateTelemetryThresholdActivity(input: {
  organizationId: string;
  projectId: string;
  loopId: string;
  goalId: string;
}): Promise<{
  breached: boolean;
  metricName?: string;
  endpointOrService?: string;
  observedValue?: number | null;
  targetValue?: number | null;
  reason: string;
}> {
  const prisma = getWorkerPrisma();

  const [goal, loop, latestMetric] = await Promise.all([
    prisma.improvementGoal.findFirst({
      where: { id: input.goalId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.improvementLoop.findFirst({
      where: { id: input.loopId, projectId: input.projectId, organizationId: input.organizationId },
    }),
    prisma.performanceMetric.findFirst({
      where: { projectId: input.projectId, organizationId: input.organizationId },
      orderBy: { windowStart: 'desc' },
    }),
  ]);

  if (!goal || !loop || !latestMetric) {
    return { breached: false, reason: 'No telemetry samples recorded yet' };
  }

  const targetValues = (goal.targetValues || {}) as Record<string, unknown>;
  const targetP95 = typeof targetValues.p95_ms === 'number' ? targetValues.p95_ms : null;
  const targetErr = typeof targetValues.error_rate === 'number' ? targetValues.error_rate : null;

  if (targetP95 !== null && latestMetric.p95Ms !== null && latestMetric.p95Ms > targetP95) {
    return {
      breached: true,
      metricName: latestMetric.metricName,
      endpointOrService: latestMetric.endpointOrService,
      observedValue: latestMetric.p95Ms,
      targetValue: targetP95,
      reason: `Observed p95 latency ${latestMetric.p95Ms}ms exceeds goal target ${targetP95}ms`,
    };
  }

  if (targetErr !== null && latestMetric.errorRate !== null && latestMetric.errorRate > targetErr) {
    return {
      breached: true,
      metricName: latestMetric.metricName,
      endpointOrService: latestMetric.endpointOrService,
      observedValue: latestMetric.errorRate,
      targetValue: targetErr,
      reason: `Observed error rate ${latestMetric.errorRate} exceeds goal target ${targetErr}`,
    };
  }

  if (latestMetric.isAnomalous) {
    return {
      breached: true,
      metricName: latestMetric.metricName,
      endpointOrService: latestMetric.endpointOrService,
      observedValue: latestMetric.p95Ms ?? latestMetric.errorRate,
      targetValue: targetP95 ?? targetErr,
      reason: 'Latest telemetry metric flagged as anomalous by ingestion thresholds',
    };
  }

  return {
    breached: false,
    metricName: latestMetric.metricName,
    endpointOrService: latestMetric.endpointOrService,
    observedValue: latestMetric.p95Ms,
    targetValue: targetP95,
    reason: 'Latest telemetry within configured goal targets',
  };
}
