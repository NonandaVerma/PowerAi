import { EVENT_SCHEMA_VERSION, LOOP_EXECUTION_STAGES, REALTIME_EVENTS } from '@powerai/shared-schemas';
import { BadRequestError } from '../../middleware/errorHandler.js';

export const DEFAULT_BUDGET_CONFIG = Object.freeze({
  maxExecutionsPerDay: 12,
  maxCodingTasksPerDay: 6,
  maxRepairAttempts: 3,
  maxRepeatedFailures: 3,
  maxConcurrentExecutions: 1,
  maxEventsPerWindow: 25,
  cooldownMinutes: 30,
  coalesceWindowSeconds: 120,
  executionWindowStartHour: null,
  executionWindowEndHour: null,
});

export const CADENCE_PRESETS = Object.freeze({
  '15m': '*/15 * * * *',
  '30m': '*/30 * * * *',
  '1h': '0 * * * *',
  '6h': '0 */6 * * *',
  '24h': '0 0 * * *',
});

export function resolveScheduleCron(cadenceOrCron) {
  if (!cadenceOrCron) return '*/15 * * * *';
  const raw = String(cadenceOrCron).trim();
  if (CADENCE_PRESETS[raw]) return CADENCE_PRESETS[raw];
  const parts = raw.split(/\s+/);
  if (parts.length !== 5) {
    throw new BadRequestError('Schedule must be a cadence preset (15m, 30m, 1h, 6h, 24h) or a valid 5-field cron expression.');
  }
  const minMatch = parts[0].match(/^\*\/(\d+)$/);
  if (minMatch && Number(minMatch[1]) < 5) {
    throw new BadRequestError('Minimum allowed recurring schedule interval is every 5 minutes (*/5 * * * *).');
  }
  return raw;
}

export function computeNextScheduledAt(cronExpr, fromDate = new Date()) {
  const expr = String(cronExpr || '*/15 * * * *').trim();
  const minMatch = expr.match(/^\*\/(\d+)\s+\*\s+\*\s+\*\s+\*$/);
  if (minMatch) {
    return new Date(fromDate.getTime() + Number(minMatch[1]) * 60_000);
  }
  const hourMatch = expr.match(/^0\s+\*\/(\d+)\s+\*\s+\*\s+\*$/);
  if (hourMatch) {
    return new Date(fromDate.getTime() + Number(hourMatch[1]) * 3600_000);
  }
  if (expr === '0 * * * *') return new Date(fromDate.getTime() + 3600_000);
  if (expr === '0 0 * * *') return new Date(fromDate.getTime() + 24 * 3600_000);
  return new Date(fromDate.getTime() + 15 * 60_000);
}

export function createInitialStageCheckpoints() {
  const checkpoints = {};
  for (const stage of LOOP_EXECUTION_STAGES) {
    checkpoints[stage] = {
      stage,
      status: 'NOT_STARTED',
      startedAt: null,
      completedAt: null,
      refs: {},
      error: null,
    };
  }
  return checkpoints;
}

export function mergeStageCheckpoint(existing = {}, stage, update = {}) {
  const base = createInitialStageCheckpoints();
  const current = { ...base, ...(existing || {}) };
  const prev = current[stage] || { stage, status: 'NOT_STARTED', startedAt: null, completedAt: null, refs: {}, error: null };
  const nowIso = new Date().toISOString();
  const nextStatus = update.status || prev.status;

  current[stage] = {
    stage,
    status: nextStatus,
    startedAt: prev.startedAt || (nextStatus !== 'NOT_STARTED' ? nowIso : null),
    completedAt:
      nextStatus === 'COMPLETED' || nextStatus === 'FAILED' || nextStatus === 'SKIPPED'
        ? update.completedAt || nowIso
        : null,
    refs: { ...(prev.refs || {}), ...(update.refs || {}) },
    error: update.error !== undefined ? update.error : prev.error,
    ...(update.note ? { note: update.note } : {}),
  };
  return current;
}

export async function evaluateAndConsumeLoopBudget({
  prisma,
  loop,
  kind = 'execution',
  now = new Date(),
  eventBus = null,
}) {
  if (loop.status === 'ARCHIVED') {
    return { allowed: false, code: 'LOOP_ARCHIVED', reason: 'Loop is archived and cannot execute.' };
  }
  if (loop.status === 'PAUSED') {
    return { allowed: false, code: 'LOOP_PAUSED', reason: 'Loop is currently paused.' };
  }

  const cfg = { ...DEFAULT_BUDGET_CONFIG, ...(loop.budgetConfig || {}) };
  const todayKey = now.toISOString().slice(0, 10);
  const rawUsage = loop.budgetUsage || {};
  const usage =
    rawUsage.date === todayKey
      ? { ...rawUsage }
      : {
          date: todayKey,
          executionsToday: 0,
          codingTasksToday: 0,
          eventsInWindow: 0,
          windowStartIso: now.toISOString(),
          consecutiveFailures: Number(rawUsage.consecutiveFailures || 0),
          cooldownUntil: rawUsage.cooldownUntil || null,
          lastBlockedReason: null,
        };

  if (usage.cooldownUntil && new Date(usage.cooldownUntil) > now) {
    return {
      allowed: false,
      code: 'COOLDOWN_ACTIVE',
      reason: `Cooldown active until ${usage.cooldownUntil} after ${usage.consecutiveFailures} consecutive failure(s).`,
      usage,
    };
  }

  // Optional UTC execution window check
  if (cfg.executionWindowStartHour !== null && cfg.executionWindowEndHour !== null) {
    const hr = now.getUTCHours();
    const startH = Number(cfg.executionWindowStartHour);
    const endH = Number(cfg.executionWindowEndHour);
    const inWindow = startH <= endH ? hr >= startH && hr < endH : hr >= startH || hr < endH;
    if (!inWindow) {
      return {
        allowed: false,
        code: 'OUTSIDE_EXECUTION_WINDOW',
        reason: `Current UTC hour (${hr}) is outside configured execution window (${startH}:00–${endH}:00 UTC).`,
        usage,
      };
    }
  }

  // Check concurrent active executions
  if (kind === 'execution') {
    const activeExecs = await prisma.loopExecution.count({
      where: {
        loopId: loop.id,
        completedAt: null,
        cancelledAt: null,
        status: {
          notIn: ['MONITORING', 'SUCCESSFUL', 'FAILED', 'PAUSED', 'ARCHIVED'],
        },
      },
    });
    if (activeExecs >= Number(cfg.maxConcurrentExecutions || 1)) {
      return {
        allowed: false,
        code: 'MAX_CONCURRENT_EXECUTIONS',
        reason: `Loop already has ${activeExecs} active execution(s) (limit: ${cfg.maxConcurrentExecutions}).`,
        usage,
      };
    }
    if (Number(usage.executionsToday || 0) >= Number(cfg.maxExecutionsPerDay || 12)) {
      const reason = `Daily execution limit reached (${usage.executionsToday}/${cfg.maxExecutionsPerDay}).`;
      await recordBudgetBlocked({ prisma, loop, usage, reason, eventBus });
      return { allowed: false, code: 'MAX_EXECUTIONS_PER_DAY', reason, usage };
    }
    usage.executionsToday = Number(usage.executionsToday || 0) + 1;
  }

  if (kind === 'coding') {
    if (Number(usage.codingTasksToday || 0) >= Number(cfg.maxCodingTasksPerDay || 6)) {
      const reason = `Daily coding task limit reached (${usage.codingTasksToday}/${cfg.maxCodingTasksPerDay}).`;
      await recordBudgetBlocked({ prisma, loop, usage, reason, eventBus });
      return { allowed: false, code: 'MAX_CODING_TASKS_PER_DAY', reason, usage };
    }
    usage.codingTasksToday = Number(usage.codingTasksToday || 0) + 1;
  }

  if (kind === 'event') {
    const winStart = usage.windowStartIso ? new Date(usage.windowStartIso) : now;
    if (now.getTime() - winStart.getTime() > 15 * 60_000) {
      usage.windowStartIso = now.toISOString();
      usage.eventsInWindow = 0;
    }
    if (Number(usage.eventsInWindow || 0) >= Number(cfg.maxEventsPerWindow || 25)) {
      return {
        allowed: false,
        code: 'MAX_EVENTS_PER_WINDOW',
        reason: `Event ingestion budget exceeded (${usage.eventsInWindow}/${cfg.maxEventsPerWindow} per 15m window).`,
        usage,
      };
    }
    usage.eventsInWindow = Number(usage.eventsInWindow || 0) + 1;
  }

  usage.lastBlockedReason = null;
  await prisma.improvementLoop.update({
    where: { id: loop.id },
    data: { budgetUsage: usage },
  });

  return { allowed: true, usage };
}

async function recordBudgetBlocked({ prisma, loop, usage, reason, eventBus }) {
  const nextUsage = { ...usage, lastBlockedReason: reason };
  await prisma.improvementLoop.update({
    where: { id: loop.id },
    data: { budgetUsage: nextUsage, healthStatus: 'BUDGET_LIMITED' },
  });
  await prisma.loopEvent.create({
    data: {
      organizationId: loop.organizationId,
      projectId: loop.projectId,
      loopId: loop.id,
      eventType: 'LOOP_BUDGET_REACHED',
      actorType: 'SYSTEM',
      summary: reason,
      payload: { schemaVersion: EVENT_SCHEMA_VERSION, budgetUsage: nextUsage },
    },
  });
  if (eventBus) {
    await eventBus.publish({
      schemaVersion: EVENT_SCHEMA_VERSION,
      event: REALTIME_EVENTS.LOOP_BUDGET_EXCEEDED,
      organizationId: loop.organizationId,
      projectId: loop.projectId,
      payload: { loopId: loop.id, reason },
    });
  }
}

export async function recordLoopFailureCooldown({ prisma, loop, now = new Date(), eventBus = null }) {
  const cfg = { ...DEFAULT_BUDGET_CONFIG, ...(loop.budgetConfig || {}) };
  const prev = loop.budgetUsage || {};
  const consecutive = Number(prev.consecutiveFailures || 0) + 1;
  const hitLimit = consecutive >= Number(cfg.maxRepeatedFailures || 3);
  const cooldownUntil = hitLimit ? new Date(now.getTime() + Number(cfg.cooldownMinutes || 30) * 60_000).toISOString() : prev.cooldownUntil || null;
  const nextUsage = {
    ...prev,
    date: now.toISOString().slice(0, 10),
    consecutiveFailures: consecutive,
    cooldownUntil,
    ...(hitLimit ? { lastBlockedReason: `Cooldown triggered after ${consecutive} consecutive failures` } : {}),
  };

  await prisma.improvementLoop.update({
    where: { id: loop.id },
    data: {
      budgetUsage: nextUsage,
      healthStatus: hitLimit ? 'COOLDOWN' : 'DEGRADED',
    },
  });

  if (hitLimit && eventBus) {
    await eventBus.publish({
      schemaVersion: EVENT_SCHEMA_VERSION,
      event: REALTIME_EVENTS.LOOP_BUDGET_EXCEEDED,
      organizationId: loop.organizationId,
      projectId: loop.projectId,
      payload: { loopId: loop.id, reason: nextUsage.lastBlockedReason, cooldownUntil },
    });
  }
  return nextUsage;
}

export async function evaluateGoalProgress({ prisma, goal }) {
  const metricName = goal.metricName || goal.successMetrics?.[0]?.metric || null;
  if (!metricName) {
    return { metricName: null, baselineValue: null, currentValue: null, progressPercent: null, sufficientData: false };
  }

  const targetRaw = goal.targetValues?.[metricName] ?? goal.successMetrics?.[0]?.target ?? Object.values(goal.targetValues || {})[0];
  const targetVal = typeof targetRaw === 'number' ? targetRaw : null;

  const def = await prisma.metricDefinition.findFirst({
    where: { projectId: goal.projectId, organizationId: goal.organizationId, name: metricName },
  });
  const latestObs = def
    ? await prisma.metricObservation.findMany({
        where: { projectId: goal.projectId, metricDefinitionId: def.id },
        orderBy: { timestamp: 'desc' },
        take: 5,
      })
    : [];

  const baselineRow = await prisma.metricBaseline.findFirst({
    where: { projectId: goal.projectId, goalId: goal.id, status: 'CAPTURED' },
    orderBy: { capturedAt: 'desc' },
  });

  const baselineVal =
    baselineRow?.baselineValue ??
    (typeof goal.baselineValues?.[metricName] === 'number' ? goal.baselineValues[metricName] : null);

  if (latestObs.length === 0) {
    return {
      metricName,
      baselineValue: baselineVal,
      currentValue: null,
      targetValue: targetVal,
      progressPercent: null,
      sufficientData: false,
    };
  }

  const currentVal = Number((latestObs.reduce((s, o) => s + o.value, 0) / latestObs.length).toFixed(2));
  let progressPercent = null;
  if (baselineVal !== null && targetVal !== null && baselineVal !== targetVal) {
    const rawPct = ((baselineVal - currentVal) / (baselineVal - targetVal)) * 100;
    progressPercent = Math.max(0, Math.min(100, Number(rawPct.toFixed(1))));
  }

  await prisma.improvementGoal.update({
    where: { id: goal.id },
    data: {
      metricName,
      direction: def?.direction || goal.direction || null,
      currentValue: currentVal,
      progressPercent,
      lastEvaluatedAt: new Date(),
    },
  });

  return {
    metricName,
    direction: def?.direction || goal.direction || null,
    baselineValue: baselineVal,
    currentValue: currentVal,
    targetValue: targetVal,
    progressPercent,
    sufficientData: true,
    sampleCount: latestObs.length,
  };
}

/**
 * Routes normalized integration events to eligible active loops with coalescing and deduplication.
 */
export function createLoopEventRouter({ prisma, temporalClient = null, eventBus = null }) {
  async function routeIntegrationEvent(eventRecord) {
    if (!eventRecord?.projectId) return { routedLoops: 0, coalescedLoops: 0 };

    const loops = await prisma.improvementLoop.findMany({
      where: {
        projectId: eventRecord.projectId,
        organizationId: eventRecord.organizationId,
        status: { notIn: ['DRAFT', 'PAUSED', 'ARCHIVED'] },
      },
    });

    let routedLoops = 0;
    let coalescedLoops = 0;

    for (const loop of loops) {
      const enabledSources = loop.monitoringConfig?.enabledSources;
      if (Array.isArray(enabledSources) && enabledSources.length > 0 && !enabledSources.includes(eventRecord.provider)) {
        continue;
      }

      const budget = await evaluateAndConsumeLoopBudget({
        prisma,
        loop,
        kind: 'event',
        eventBus,
      });
      if (!budget.allowed) {
        continue;
      }

      // Check active or recent execution to coalesce burst events rather than launching duplicates
      const activeExec = await prisma.loopExecution.findFirst({
        where: {
          loopId: loop.id,
          completedAt: null,
          cancelledAt: null,
          status: { notIn: ['MONITORING', 'SUCCESSFUL', 'FAILED', 'PAUSED', 'ARCHIVED'] },
        },
        orderBy: { createdAt: 'desc' },
      });

      if (activeExec) {
        const existingIds = Array.isArray(activeExec.coalescedEventIds) ? activeExec.coalescedEventIds : [];
        if (existingIds.includes(eventRecord.id)) continue;

        await prisma.loopExecution.update({
          where: { id: activeExec.id },
          data: { coalescedEventIds: [...existingIds, eventRecord.id] },
        });
        await prisma.loopEvent.create({
          data: {
            organizationId: loop.organizationId,
            projectId: loop.projectId,
            loopId: loop.id,
            executionId: activeExec.id,
            eventType: 'EVENT_COALESCED',
            actorType: 'SYSTEM',
            summary: `Coalesced ${eventRecord.provider} (${eventRecord.eventType}) into active execution`,
            payload: { integrationEventId: eventRecord.id, provider: eventRecord.provider, eventType: eventRecord.eventType },
          },
        });
        if (eventBus) {
          await eventBus.publish({
            schemaVersion: EVENT_SCHEMA_VERSION,
            event: REALTIME_EVENTS.LOOP_EVENT_COALESCED,
            organizationId: loop.organizationId,
            projectId: loop.projectId,
            payload: { loopId: loop.id, executionId: activeExec.id, integrationEventId: eventRecord.id },
          });
        }
        coalescedLoops += 1;
        continue;
      }

      if (temporalClient) {
        await temporalClient
          .signalIntegrationEvent?.(loop.id, {
            eventId: eventRecord.id,
            provider: eventRecord.provider,
            eventType: eventRecord.eventType,
            severity: eventRecord.severity || 'INFO',
            environment: eventRecord.environment || 'production',
            resourceType: eventRecord.resourceType || 'event',
            resourceId: eventRecord.resourceId || null,
            actionable: ['HIGH', 'CRITICAL'].includes(String(eventRecord.severity || '').toUpperCase()) ||
              eventRecord.eventType.includes('regressed') ||
              eventRecord.eventType.includes('firing') ||
              eventRecord.eventType.includes('drop_off') ||
              eventRecord.eventType.includes('error'),
            occurredAt: (eventRecord.occurredAt || new Date()).toISOString?.() || new Date().toISOString(),
            data: eventRecord.normalizedData || {},
          })
          .catch(() => {});
      }
      routedLoops += 1;
    }

    return { routedLoops, coalescedLoops };
  }

  return { routeIntegrationEvent };
}
