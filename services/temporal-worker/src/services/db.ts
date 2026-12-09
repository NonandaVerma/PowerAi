import { PrismaClient } from '@prisma/client';
import Redis from 'ioredis';
import { temporalConfig } from '../config/temporal.config';

let prisma: PrismaClient | null = null;
let redisPub: Redis | null = null;

export function getWorkerPrisma(): PrismaClient {
  if (!prisma) {
    prisma = new PrismaClient({
      datasources: { db: { url: temporalConfig.DATABASE_URL } },
    });
  }
  return prisma;
}

export async function publishWorkerEvent(event: Record<string, unknown>): Promise<void> {
  try {
    if (!redisPub) {
      redisPub = new Redis(temporalConfig.REDIS_URL, { lazyConnect: true, maxRetriesPerRequest: 1 });
      redisPub.on('error', () => {});
      await redisPub.connect().catch(() => {});
    }
    if (redisPub.status === 'ready') {
      await redisPub.publish(
        'powerai:events',
        JSON.stringify({ ...event, timestamp: new Date().toISOString() })
      );
    }
  } catch {
    // Non-fatal if Redis is temporarily unavailable during local testing
  }
}

export async function closeWorkerClients(): Promise<void> {
  if (redisPub) {
    await redisPub.quit().catch(() => {});
    redisPub = null;
  }
  if (prisma) {
    await prisma.$disconnect().catch(() => {});
    prisma = null;
  }
}

export async function getProjectSourceSnapshot(
  client: PrismaClient,
  organizationId: string,
  projectId: string
): Promise<{
  projectId: string;
  analysisMode: string;
  connectedProviders: string[];
  skippedSources: Array<{ provider: string; reason: string }>;
  categoryAvailability: Record<string, { status: string; reason: string }>;
  missingContext: string[];
}> {
  const [project, integrations, bindings, repos, latestProfile] = await Promise.all([
    client.project.findFirst({ where: { id: projectId, organizationId } }),
    client.integration.findMany({ where: { organizationId } }),
    client.integrationProjectBinding.findMany({ where: { projectId, organizationId } }),
    client.repository.findMany({ where: { projectId, organizationId } }),
    client.applicationProfile.findFirst({ where: { projectId, organizationId }, orderBy: { analyzedAt: 'desc' } }),
  ]);

  const boundIds = new Set(bindings.map((b) => b.integrationId));
  const projectInts = integrations.filter((i) => i.projectId === projectId || boundIds.has(i.id));
  const connected = new Set(
    projectInts.filter((i) => i.status === 'CONNECTED').map((i) => String(i.provider))
  );
  const sourceCodeAvail = repos.length > 0 || Boolean(latestProfile) || connected.has('GITHUB');

  const checkProvider = (provider: string, catLabel: string) => {
    if (connected.has(provider)) {
      return { status: 'AVAILABLE', reason: `${provider} connected for ${catLabel}` };
    }
    const found = projectInts.find((i) => String(i.provider) === provider);
    if (found) {
      return { status: found.status === 'ERROR' ? 'FAILED' : 'NOT_CONFIGURED', reason: `${provider} status is ${found.status}` };
    }
    return { status: 'NOT_SELECTED', reason: `${provider} not connected for project` };
  };

  const sentry = checkProvider('SENTRY', 'error monitoring');
  const posthog = checkProvider('POSTHOG', 'product analytics');
  const prom = checkProvider('PROMETHEUS', 'infrastructure metrics');
  const vercel = checkProvider('VERCEL', 'deployments');

  const categoryAvailability = {
    source_code: { status: sourceCodeAvail ? 'AVAILABLE' : 'NOT_CONFIGURED', reason: sourceCodeAvail ? 'Repository connected' : 'No repository linked' },
    application_errors: sentry,
    product_analytics: posthog,
    infrastructure_metrics: prom,
    deployment_outcomes: vercel,
  };

  const hasRuntime = [sentry, posthog, prom, vercel].some((c) => c.status === 'AVAILABLE');
  const analysisMode =
    project?.analysisMode ||
    (sourceCodeAvail && hasRuntime ? 'HYBRID' : !sourceCodeAvail && hasRuntime ? 'CONNECTED_DATA' : 'SOURCE_CODE_ONLY');

  const skippedSources: Array<{ provider: string; reason: string }> = [];
  if (sentry.status !== 'AVAILABLE') skippedSources.push({ provider: 'SENTRY', reason: `Skipped Sentry error sync (${sentry.status})` });
  if (prom.status !== 'AVAILABLE') skippedSources.push({ provider: 'PROMETHEUS', reason: `Skipped Prometheus metrics collection (${prom.status})` });
  if (posthog.status !== 'AVAILABLE') skippedSources.push({ provider: 'POSTHOG', reason: `Skipped PostHog funnel analysis (${posthog.status})` });
  if (vercel.status !== 'AVAILABLE') skippedSources.push({ provider: 'VERCEL', reason: `Skipped Vercel deployment sync (${vercel.status})` });

  const missingContext = skippedSources.map((s) => `${s.provider}: ${s.reason}`);

  return {
    projectId,
    analysisMode,
    connectedProviders: Array.from(connected),
    skippedSources,
    categoryAvailability,
    missingContext,
  };
}

export async function getProjectEngineeringContext(
  client: PrismaClient,
  organizationId: string,
  projectId: string,
  opts: { stage?: string; query?: string; affectedFiles?: string[] } = {}
): Promise<Record<string, unknown> | null> {
  try {
    const [entities, memories, tasks, reflections] = await Promise.all([
      client.knowledgeEntity.findMany({
        where: { projectId, organizationId, validityStatus: { not: 'INVALIDATED' } },
        orderBy: [{ confidence: 'desc' }, { lastVerifiedAt: 'desc' }],
        take: 25,
      }),
      client.engineeringMemory.findMany({
        where: { projectId, organizationId, validityStatus: { not: 'INVALIDATED' } },
        orderBy: { lastConfirmedAt: 'desc' },
        take: 25,
      }),
      client.engineeringTask.findMany({
        where: { projectId, organizationId },
        orderBy: { createdAt: 'desc' },
        take: 10,
      }),
      client.reflectionReport.findMany({
        where: { projectId, organizationId },
        orderBy: { createdAt: 'desc' },
        take: 6,
      }),
    ]);

    const entityIds = entities.map((e) => e.id);
    const relationships =
      entityIds.length > 0
        ? await client.knowledgeRelationship.findMany({
            where: {
              projectId,
              organizationId,
              validityStatus: { not: 'INVALIDATED' },
              OR: [{ sourceEntityId: { in: entityIds } }, { targetEntityId: { in: entityIds } }],
            },
            take: 30,
          })
        : [];
    const byId = new Map(entities.map((e) => [e.id, e]));

    return {
      projectId,
      stage: opts.stage || 'general',
      query: opts.query || '',
      relevantEntities: entities,
      relationshipPaths: relationships.map((r) => ({
        id: r.id,
        relationType: r.relationType,
        sourceKey: byId.get(r.sourceEntityId)?.entityKey || r.sourceEntityId,
        targetKey: byId.get(r.targetEntityId)?.entityKey || r.targetEntityId,
        evidenceFile: r.evidenceFile,
        evidenceLine: r.evidenceLine,
        provenance: r.provenance,
        confidence: r.confidence,
        validityStatus: r.validityStatus,
      })),
      historicalMemories: memories,
      unresolvedQuestions: memories.filter((m) => m.category === 'UNRESOLVED' && m.validityStatus === 'CURRENT').slice(0, 6),
      executionHistory: tasks.map((t) => ({
        id: t.id,
        title: t.title,
        status: t.status,
        branchName: t.branchName,
        errorDetails: t.errorDetails,
      })),
      operationalHistory: reflections.map((r) => ({
        id: r.id,
        overallOutcome: r.overallOutcome,
        productOutcome: r.productOutcome,
        summary: r.summary,
      })),
    };
  } catch {
    return null;
  }
}

export async function recordWorkerMemory(
  client: PrismaClient,
  input: {
    organizationId: string;
    projectId: string;
    memoryKey: string;
    category: 'ARCHITECTURE' | 'ENGINEERING' | 'DECISION' | 'EXECUTION' | 'OPERATIONAL' | 'UNRESOLVED';
    memoryType: string;
    title: string;
    content: Record<string, unknown>;
    provenance?: 'SOURCE_VERIFIED' | 'INFERRED' | 'AI_SUGGESTED' | 'INTEGRATION_IMPORTED' | 'HUMAN_CONFIRMED';
    verificationStatus?: string;
    relatedFilePaths?: string[];
    relatedEntityKeys?: string[];
    metadata?: Record<string, unknown>;
    loopId?: string | null;
    taskId?: string | null;
    reflectionId?: string | null;
  }
): Promise<void> {
  try {
    await client.engineeringMemory.upsert({
      where: {
        projectId_memoryKey: {
          projectId: input.projectId,
          memoryKey: input.memoryKey,
        },
      },
      update: {
        category: input.category,
        memoryType: input.memoryType,
        title: input.title,
        content: input.content as any,
        relatedFilePaths: (input.relatedFilePaths || []) as any,
        relatedEntityKeys: (input.relatedEntityKeys || []) as any,
        verificationStatus: input.verificationStatus || 'VERIFIED',
        metadata: (input.metadata || {}) as any,
        validityStatus: 'CURRENT',
        lastConfirmedAt: new Date(),
      },
      create: {
        organizationId: input.organizationId,
        projectId: input.projectId,
        memoryKey: input.memoryKey,
        category: input.category,
        memoryType: input.memoryType,
        title: input.title,
        content: input.content as any,
        provenance: input.provenance || 'INFERRED',
        verificationStatus: input.verificationStatus || 'VERIFIED',
        validityStatus: 'CURRENT',
        confidence: 0.85,
        relatedFilePaths: (input.relatedFilePaths || []) as any,
        relatedEntityKeys: (input.relatedEntityKeys || []) as any,
        metadata: (input.metadata || {}) as any,
        loopId: input.loopId || null,
        taskId: input.taskId || null,
        reflectionId: input.reflectionId || null,
      },
    });
  } catch {
    // Non-fatal in worker memory logging
  }
}
