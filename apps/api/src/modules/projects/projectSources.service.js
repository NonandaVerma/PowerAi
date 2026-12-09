import {
  ANALYSIS_MODES,
  DATA_SOURCE_CATEGORIES,
  EVENT_SCHEMA_VERSION,
  EVIDENCE_AVAILABILITY_STATES,
  REALTIME_EVENTS,
} from '@powerai/shared-schemas';
import { BadRequestError, NotFoundError } from '../../middleware/errorHandler.js';

const DEFAULT_STALE_MS = 24 * 60 * 60 * 1000;

export function computeFreshness(integration, latestSyncRun, now = new Date()) {
  if (!integration) {
    return { freshness: 'NOT_APPLICABLE', ageMinutes: null, lastSyncedAt: null, lastErrorMessage: null };
  }
  if (latestSyncRun && ['FAILED', 'RATE_LIMITED'].includes(latestSyncRun.status)) {
    return {
      freshness: 'SYNC_FAILED',
      ageMinutes: integration.lastSyncedAt ? Math.round((now - new Date(integration.lastSyncedAt)) / 60_000) : null,
      lastSyncedAt: integration.lastSyncedAt || null,
      lastAttemptedAt: latestSyncRun.startedAt || null,
      lastErrorCode: latestSyncRun.errorCode || integration.lastErrorCode || null,
      lastErrorMessage: latestSyncRun.errorMessage || integration.lastErrorMessage || 'Latest sync failed',
    };
  }
  const syncTs = integration.lastSyncedAt || latestSyncRun?.completedAt || null;
  if (!syncTs) {
    return {
      freshness: 'NEVER_SYNCED',
      ageMinutes: null,
      lastSyncedAt: null,
      lastAttemptedAt: latestSyncRun?.startedAt || integration.lastCheckedAt || null,
      lastErrorCode: integration.lastErrorCode || null,
      lastErrorMessage: integration.lastErrorMessage || null,
    };
  }
  const ageMs = now.getTime() - new Date(syncTs).getTime();
  const ageMinutes = Math.max(0, Math.round(ageMs / 60_000));
  return {
    freshness: ageMs > DEFAULT_STALE_MS ? 'STALE' : 'FRESH',
    ageMinutes,
    lastSyncedAt: new Date(syncTs).toISOString(),
    lastAttemptedAt: latestSyncRun?.startedAt || integration.lastCheckedAt || null,
    lastErrorCode: integration.lastErrorCode || null,
    lastErrorMessage: integration.lastErrorMessage || null,
  };
}

function mapProviderToEvidenceAvailability({ providerId, meta, selection, integration, latestSyncRun, repositories, latestProfile }) {
  const isGithubWithRepo = providerId === 'GITHUB' && (repositories.length > 0 || Boolean(latestProfile));

  if (integration) {
    const freshnessInfo = computeFreshness(integration, latestSyncRun);
    if (integration.status === 'ERROR') {
      return { availability: 'FAILED', reason: integration.lastErrorMessage || `${meta.displayName} connection failed.`, freshnessInfo };
    }
    if (integration.status === 'DISCONNECTED') {
      return { availability: 'NOT_CONFIGURED', reason: `${meta.displayName} is disconnected. Reconnect to resume ingestion.`, freshnessInfo };
    }
    if (integration.status === 'NOT_CONFIGURED' || integration.status === 'CONFIGURED') {
      return {
        availability: isGithubWithRepo ? 'PARTIALLY_AVAILABLE' : 'NOT_CONFIGURED',
        reason: isGithubWithRepo
          ? 'Repository source is linked; GitHub API credentials are saved/unverified.'
          : `${meta.displayName} credentials saved (${integration.status}) but not yet verified via test connection.`,
        freshnessInfo,
      };
    }
    if (integration.status === 'DEGRADED' || freshnessInfo.freshness === 'SYNC_FAILED') {
      return {
        availability: 'FAILED',
        reason: integration.lastErrorMessage || `${meta.displayName} synchronization failed or is degraded.`,
        freshnessInfo,
      };
    }
    if (freshnessInfo.freshness === 'STALE') {
      return {
        availability: 'STALE',
        reason: `${meta.displayName} last synced ${Math.round((freshnessInfo.ageMinutes || 0) / 60)}h ago; refresh synchronization.`,
        freshnessInfo,
      };
    }
    if (integration.status === 'CONNECTED') {
      return {
        availability: 'AVAILABLE',
        reason: integration.configJson?.fixtureMode
          ? `${meta.displayName} connected in deterministic fixture mode.`
          : `${meta.displayName} connected and verified.`,
        freshnessInfo,
      };
    }
  }

  if (isGithubWithRepo) {
    return {
      availability: 'AVAILABLE',
      reason: `Repository linked (${repositories[0]?.fullName || 'local/clone URL'}); source-code analysis enabled.`,
      freshnessInfo: { freshness: latestProfile ? 'FRESH' : 'NEVER_SYNCED', ageMinutes: null, lastSyncedAt: repositories[0]?.lastSyncedAt || null },
    };
  }

  if (selection?.isSelected && !selection?.isSkipped) {
    return {
      availability: 'NOT_CONFIGURED',
      reason: `${meta.displayName} is selected for this project but credentials have not been configured yet.`,
      freshnessInfo: { freshness: 'NOT_APPLICABLE', ageMinutes: null, lastSyncedAt: null },
    };
  }

  return {
    availability: 'NOT_SELECTED',
    reason: `${meta.displayName} has not been selected for this project.`,
    freshnessInfo: { freshness: 'NOT_APPLICABLE', ageMinutes: null, lastSyncedAt: null },
  };
}

function resolveDisplayState({ selection, integration, repositories }) {
  if (integration) {
    const fixtureBacked = Boolean(integration.configJson?.fixtureMode || integration.metadata?.fixtureBacked);
    if (integration.status === 'CONNECTED' && fixtureBacked) return 'FIXTURE_BACKED';
    return integration.status;
  }
  if (selection?.isSelected && !selection?.isSkipped) return 'SELECTED';
  if (selection?.provider === 'GITHUB' && repositories.length > 0) return 'CONNECTED';
  return 'NOT_SELECTED';
}

export function createProjectSourcesService({ prisma, registry, integrationService, audit, eventBus }) {
  async function loadProjectState(projectId, organizationId) {
    const project = await prisma.project.findFirst({
      where: { id: projectId, organizationId },
    });
    if (!project) throw new NotFoundError('Project not found');

    const [
      repositories,
      selections,
      integrations,
      bindings,
      latestProfile,
      metricObsCount,
      runtimeMetricCount,
      testExecCount,
      syncRuns,
    ] = await Promise.all([
      prisma.repository.findMany({ where: { projectId, organizationId } }),
      prisma.projectDataSourceSelection.findMany({ where: { projectId, organizationId } }),
      prisma.integration.findMany({ where: { organizationId } }),
      prisma.integrationProjectBinding.findMany({ where: { projectId, organizationId } }),
      prisma.applicationProfile.findFirst({ where: { projectId, organizationId }, orderBy: { analyzedAt: 'desc' } }),
      prisma.metricObservation.count({
        where: {
          projectId,
          organizationId,
          source: { in: ['INTERNAL', 'REST_JSON', 'WEBHOOK', 'PROMETHEUS', 'OPENTELEMETRY'] },
        },
      }),
      prisma.performanceMetric.count({ where: { projectId, organizationId } }),
      prisma.testExecution.count({ where: { projectId, organizationId } }),
      prisma.integrationSyncRun.findMany({
        where: { organizationId, projectId },
        orderBy: { startedAt: 'desc' },
        take: 40,
      }),
    ]);

    const bindingByIntId = new Map(bindings.map((b) => [b.integrationId, b]));
    const latestRunByIntId = new Map();
    for (const run of syncRuns) {
      if (!latestRunByIntId.has(run.integrationId)) {
        latestRunByIntId.set(run.integrationId, run);
      }
    }

    // Match project-scoped integrations OR explicitly bound org integrations
    const projectIntegrations = integrations.filter(
      (i) => i.projectId === projectId || bindingByIntId.has(i.id)
    );
    const integrationByProvider = new Map();
    for (const intRow of projectIntegrations) {
      if (!integrationByProvider.has(intRow.provider) || intRow.projectId === projectId) {
        integrationByProvider.set(intRow.provider, intRow);
      }
    }

    return {
      project,
      repositories: repositories || [],
      selections,
      bindings,
      bindingByIntId,
      integrationByProvider,
      latestRunByIntId,
      latestProfile,
      metricObsCount,
      runtimeMetricCount,
      testExecCount,
    };
  }

  async function getProjectDataSourceProfile({ projectId, organizationId }) {
    const state = await loadProjectState(projectId, organizationId);
    const allProviders = registry.listProviders();
    const selByProvider = new Map(state.selections.map((s) => [s.provider, s]));

    const providers = allProviders.map((meta) => {
      const selection = selByProvider.get(meta.providerId) || null;
      const integration = state.integrationByProvider.get(meta.providerId) || null;
      const binding = integration ? state.bindingByIntId.get(integration.id) || null : null;
      const latestSyncRun = integration ? state.latestRunByIntId.get(integration.id) || null : null;

      const { availability, reason, freshnessInfo } = mapProviderToEvidenceAvailability({
        providerId: meta.providerId,
        meta,
        selection,
        integration,
        latestSyncRun,
        repositories: state.repositories,
        latestProfile: state.latestProfile,
      });

      const displayState = resolveDisplayState({
        selection,
        integration,
        repositories: state.repositories,
      });

      const isGithubRepoConnected = meta.providerId === 'GITHUB' && state.repositories.length > 0;
      const isSelected = Boolean(
        (selection?.isSelected && !selection?.isSkipped) || integration || isGithubRepoConnected
      );

      const safeIntegration = integration ? integrationService.sanitizeIntegration(integration) : null;

      return {
        provider: meta.providerId,
        displayName: meta.displayName,
        category: meta.category,
        categoryKey: meta.categoryKey,
        evidenceCategory: meta.evidenceCategory,
        description: meta.description,
        icon: meta.icon,
        isOptional: meta.isOptional !== false,
        supportedCapabilities: meta.capabilities,
        supportedDataTypes: meta.supportedDataTypes || [],
        availableSyncMethods: meta.availableSyncMethods || [],
        supportedAuthMethods: meta.supportedAuthMethods || [],
        requiredCredentialTypes: meta.requiredCredentialTypes || [],
        configSchema: meta.configSchema || {},
        documentationGuidance: meta.documentationGuidance || '',
        isSelected,
        isSkipped: Boolean(selection?.isSkipped),
        selectionState: selection?.selectionState || (isSelected ? 'SELECTED' : 'NOT_SELECTED'),
        displayState,
        connectionStatus: integration ? integration.status : isGithubRepoConnected ? 'CONNECTED' : 'NOT_CONFIGURED',
        fixtureBacked: Boolean(safeIntegration?.fixtureBacked),
        syncEnabled: binding ? binding.isEnabled : true,
        binding: binding
          ? {
              id: binding.id,
              externalProjectId: binding.externalProjectId,
              environment: binding.environment,
              isEnabled: binding.isEnabled,
              lastSyncedAt: binding.lastSyncedAt,
            }
          : null,
        evidenceAvailability: availability,
        availabilityReason: reason,
        freshness: freshnessInfo,
        integration: safeIntegration,
      };
    });

    // Aggregate per evidence category
    const categoryOrder = DATA_SOURCE_CATEGORIES;
    const categoryAvailability = {};
    const providerMap = new Map(providers.map((p) => [p.provider, p]));

    const sourceCodeAvailable =
      state.repositories.length > 0 ||
      Boolean(state.latestProfile) ||
      providerMap.get('GITHUB')?.evidenceAvailability === 'AVAILABLE';

    categoryAvailability.source_code = {
      category: 'Source code',
      provider: 'GITHUB',
      status: sourceCodeAvailable
        ? providerMap.get('GITHUB')?.evidenceAvailability === 'STALE'
          ? 'STALE'
          : 'AVAILABLE'
        : providerMap.get('GITHUB')?.evidenceAvailability || 'NOT_CONFIGURED',
      reason: sourceCodeAvailable
        ? `${state.repositories.length} linked repository(ies)${state.latestProfile ? ` · Latest architecture profile (${state.latestProfile.architectureType})` : ''}.`
        : 'No GitHub integration or repository linked yet.',
    };

    const singleMap = [
      ['application_errors', 'Application errors', 'SENTRY'],
      ['product_analytics', 'Product analytics', 'POSTHOG'],
      ['deployment_outcomes', 'Deployment outcomes', 'VERCEL'],
      ['team_communication', 'Team communication', 'SLACK'],
      ['extensible_tools', 'Extensible MCP tools', 'MCP'],
    ];

    for (const [key, label, pid] of singleMap) {
      const p = providerMap.get(pid);
      categoryAvailability[key] = {
        category: label,
        provider: pid,
        status: p?.evidenceAvailability || 'UNSUPPORTED',
        reason: p?.availabilityReason || `${label} unavailable.`,
      };
    }

    // Infrastructure metrics can come from PROMETHEUS, OPENTELEMETRY, or direct metric observations
    const prom = providerMap.get('PROMETHEUS');
    const otlp = providerMap.get('OPENTELEMETRY');
    let infraStatus = prom?.evidenceAvailability || 'NOT_SELECTED';
    let infraReason = prom?.availabilityReason || 'No infrastructure monitoring connected.';
    if (prom?.evidenceAvailability === 'AVAILABLE' || otlp?.evidenceAvailability === 'AVAILABLE') {
      infraStatus = 'AVAILABLE';
      infraReason = 'Runtime performance and infrastructure telemetry available.';
    } else if (state.metricObsCount > 0 || state.runtimeMetricCount > 0) {
      infraStatus = 'PARTIALLY_AVAILABLE';
      infraReason = `Direct runtime telemetry ingested (${state.metricObsCount + state.runtimeMetricCount} records), though Prometheus is ${prom?.evidenceAvailability || 'NOT_SELECTED'}.`;
    }
    categoryAvailability.infrastructure_metrics = {
      category: 'Infrastructure & runtime metrics',
      provider: prom?.isSelected ? 'PROMETHEUS' : otlp?.isSelected ? 'OPENTELEMETRY' : 'PROMETHEUS',
      status: infraStatus,
      reason: infraReason,
    };

    // Capabilities Matrix (Section 9)
    const capabilities = [
      {
        capability: 'Code quality & complexity',
        key: 'code_quality',
        requiredEvidence: 'Repository source code',
        status: sourceCodeAvailable ? 'AVAILABLE' : 'NOT_CONFIGURED',
        reason: sourceCodeAvailable
          ? 'Inspectable via linked repository AST & static code quality analyzer.'
          : 'Connect or link a GitHub repository to enable code quality analysis.',
      },
      {
        capability: 'Security patterns',
        key: 'security_patterns',
        requiredEvidence: 'Repository source code',
        status: sourceCodeAvailable ? 'AVAILABLE' : 'NOT_CONFIGURED',
        reason: sourceCodeAvailable
          ? 'Static security pattern and hardcoded secret rules active on source files.'
          : 'Requires repository source code.',
      },
      {
        capability: 'Dependency risks',
        key: 'dependency_risks',
        requiredEvidence: 'Package manifests & dependency graph',
        status: state.latestProfile?.dependencies && Object.keys(state.latestProfile.dependencies).length > 0
          ? 'AVAILABLE'
          : sourceCodeAvailable
            ? 'PARTIALLY_AVAILABLE'
            : 'NOT_CONFIGURED',
        reason: state.latestProfile
          ? 'Dependency manifests parsed into ApplicationProfile.'
          : sourceCodeAvailable
            ? 'Repository linked; run project structure analysis to parse manifests.'
            : 'Link a repository to inspect dependencies.',
      },
      {
        capability: 'Production errors & exceptions',
        key: 'production_errors',
        requiredEvidence: 'Sentry or equivalent error monitor',
        status: categoryAvailability.application_errors.status,
        reason: categoryAvailability.application_errors.reason,
      },
      {
        capability: 'API latency & runtime performance',
        key: 'api_latency',
        requiredEvidence: 'Prometheus, OpenTelemetry, or runtime metrics',
        status: infraStatus,
        reason: infraReason,
      },
      {
        capability: 'User funnels & conversions',
        key: 'user_funnels',
        requiredEvidence: 'PostHog or equivalent product analytics',
        status: categoryAvailability.product_analytics.status,
        reason: categoryAvailability.product_analytics.reason,
      },
      {
        capability: 'Infrastructure health',
        key: 'infrastructure_health',
        requiredEvidence: 'Prometheus or equivalent monitoring',
        status: prom?.evidenceAvailability || 'NOT_SELECTED',
        reason: prom?.availabilityReason || 'Prometheus is not selected or configured.',
      },
      {
        capability: 'Deployment outcomes',
        key: 'deployment_outcomes',
        requiredEvidence: 'Vercel or equivalent deployment integration',
        status: categoryAvailability.deployment_outcomes.status,
        reason: categoryAvailability.deployment_outcomes.reason,
      },
      {
        capability: 'Testing & verification readiness',
        key: 'testing_coverage',
        requiredEvidence: 'Test files / sandbox test runs',
        status: state.testExecCount > 0 ? 'AVAILABLE' : sourceCodeAvailable ? 'PARTIALLY_AVAILABLE' : 'NOT_CONFIGURED',
        reason:
          state.testExecCount > 0
            ? `${state.testExecCount} test execution report(s) recorded.`
            : sourceCodeAvailable
              ? 'Test suites can be discovered statically and run inside sandbox containers.'
              : 'Requires repository connection.',
      },
    ];

    const hasConnectedRuntime = ['application_errors', 'product_analytics', 'infrastructure_metrics', 'deployment_outcomes'].some(
      (k) => ['AVAILABLE', 'PARTIALLY_AVAILABLE', 'STALE'].includes(categoryAvailability[k].status)
    );
    const derivedMode =
      sourceCodeAvailable && hasConnectedRuntime
        ? 'HYBRID'
        : !sourceCodeAvailable && hasConnectedRuntime
          ? 'CONNECTED_DATA'
          : 'SOURCE_CODE_ONLY';

    if (state.project.analysisMode !== derivedMode) {
      await prisma.project.update({
        where: { id: state.project.id },
        data: { analysisMode: derivedMode },
      });
    }

    // Human-readable what PowerAI understands & missing context (Section 11)
    const whatPowerAICanAnalyze = capabilities
      .filter((c) => c.status === 'AVAILABLE' || c.status === 'PARTIALLY_AVAILABLE')
      .map((c) => `${c.capability}: ${c.reason}`);

    const missingContext = [];
    const recommendations = [];

    if (categoryAvailability.application_errors.status !== 'AVAILABLE') {
      missingContext.push(
        `Production exceptions & stack traces cannot be correlated (${categoryAvailability.application_errors.status}: ${categoryAvailability.application_errors.reason}).`
      );
      recommendations.push({
        provider: 'SENTRY',
        title: 'Connect Sentry (Optional)',
        description: 'Connecting Sentry enables PowerAI to correlate live production exceptions and regressions directly with repository files.',
      });
    }
    if (infraStatus !== 'AVAILABLE') {
      missingContext.push(
        `Measured API latency, throughput, and CPU/memory saturation are unavailable (${infraStatus}). Static bottlenecks remain hypotheses until measured.`
      );
      recommendations.push({
        provider: 'PROMETHEUS',
        title: 'Connect Prometheus or OpenTelemetry (Optional)',
        description: 'Connecting Prometheus enables real runtime latency baselines, throughput measurements, and regression detection.',
      });
    }
    if (categoryAvailability.product_analytics.status !== 'AVAILABLE') {
      missingContext.push(
        `User conversion funnels and abandonment rates cannot be verified (${categoryAvailability.product_analytics.status}).`
      );
      recommendations.push({
        provider: 'POSTHOG',
        title: 'Connect PostHog (Optional)',
        description: 'Connecting PostHog adds privacy-filtered funnel conversion and retention signals to Suggestions and Reflections.',
      });
    }
    if (categoryAvailability.deployment_outcomes.status !== 'AVAILABLE') {
      missingContext.push(
        `Live deployment state cannot be automatically verified (${categoryAvailability.deployment_outcomes.status}); commits/PRs remain NOT_DEPLOYED.`
      );
      recommendations.push({
        provider: 'VERCEL',
        title: 'Connect Vercel (Optional)',
        description: 'Connecting Vercel tracks preview and production deployments separately from Git commits before reflection measurement.',
      });
    }

    return {
      projectId: state.project.id,
      projectName: state.project.name,
      analysisMode: derivedMode,
      onboarding: {
        step: state.project.onboardingStep || 1,
        completedAt: state.project.onboardingCompletedAt || null,
        skippedOptionalSources: Boolean(state.project.skippedOptionalSources),
      },
      repositoriesCount: state.repositories.length,
      hasApplicationProfile: Boolean(state.latestProfile),
      latestProfileId: state.latestProfile?.id || null,
      latestArchitectureType: state.latestProfile?.architectureType || null,
      categories: categoryOrder.map((cat) => ({
        ...cat,
        providers: providers.filter((p) => p.categoryKey === cat.key),
      })),
      providers,
      categoryAvailability,
      capabilities,
      whatPowerAICanAnalyze,
      missingContext,
      recommendations,
    };
  }

  async function saveSelections({
    organizationId,
    projectId,
    selectedProviders = [],
    skipOptionalProviders = false,
    onboardingStep = null,
    actorUserId = null,
  }) {
    const project = await prisma.project.findFirst({ where: { id: projectId, organizationId } });
    if (!project) throw new NotFoundError('Project not found');

    const normalizedSelected = new Set(
      (selectedProviders || []).map((p) => String(p).toUpperCase())
    );
    const knownIds = new Set(registry.listProviders().map((p) => p.providerId));
    for (const pid of normalizedSelected) {
      if (!knownIds.has(pid)) {
        throw new BadRequestError(`Unsupported provider '${pid}' in selection payload.`);
      }
    }

    // GITHUB is core/recommended source control; include unless explicitly omitted? Allow explicit toggle cleanly,
    // while optional providers are marked skipped when skipOptionalProviders=true.
    for (const meta of registry.listProviders()) {
      const pid = meta.providerId;
      if (pid === 'DOCKER' || pid === 'OPENTELEMETRY') {
        if (!normalizedSelected.has(pid)) continue;
      }
      const isOptional = meta.isOptional !== false;
      const isSelected = skipOptionalProviders
        ? pid === 'GITHUB'
        : normalizedSelected.has(pid);

      await prisma.projectDataSourceSelection.upsert({
        where: { projectId_provider: { projectId, provider: pid } },
        update: {
          isSelected,
          isOptional,
          isSkipped: skipOptionalProviders && isOptional,
          selectionState: isSelected ? 'SELECTED' : 'NOT_SELECTED',
          selectedById: actorUserId,
          selectedAt: new Date(),
        },
        create: {
          organizationId,
          projectId,
          provider: pid,
          isSelected,
          isOptional,
          isSkipped: skipOptionalProviders && isOptional,
          selectionState: isSelected ? 'SELECTED' : 'NOT_SELECTED',
          selectedById: actorUserId,
        },
      });
    }

    const nextStep = onboardingStep || (skipOptionalProviders ? 4 : 3);
    await prisma.project.update({
      where: { id: projectId },
      data: {
        skippedOptionalSources: Boolean(skipOptionalProviders),
        onboardingStep: Math.max(project.onboardingStep || 1, nextStep),
      },
    });

    if (audit) {
      await audit.log({
        organizationId,
        projectId,
        actorUserId,
        action: skipOptionalProviders ? 'PROJECT_ONBOARDING_SKIPPED_OPTIONAL_SOURCES' : 'PROJECT_DATA_SOURCES_SELECTED',
        resourceType: 'project',
        resourceId: projectId,
        metadata: {
          selectedProviders: Array.from(normalizedSelected),
          skipOptionalProviders: Boolean(skipOptionalProviders),
        },
      });
    }

    const profile = await getProjectDataSourceProfile({ projectId, organizationId });
    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.PROJECT_DATA_SOURCES_UPDATED,
        organizationId,
        projectId,
        payload: { analysisMode: profile.analysisMode, selectedProviders: Array.from(normalizedSelected) },
      });
    }
    return profile;
  }

  async function removeSourceFromProject({ organizationId, projectId, providerId, disconnectIntegration = false, actorUserId }) {
    const pid = String(providerId).toUpperCase();
    const project = await prisma.project.findFirst({ where: { id: projectId, organizationId } });
    if (!project) throw new NotFoundError('Project not found');

    await prisma.projectDataSourceSelection.upsert({
      where: { projectId_provider: { projectId, provider: pid } },
      update: { isSelected: false, isSkipped: true, selectionState: 'NOT_SELECTED' },
      create: {
        organizationId,
        projectId,
        provider: pid,
        isSelected: false,
        isOptional: pid !== 'GITHUB',
        isSkipped: true,
        selectionState: 'NOT_SELECTED',
        selectedById: actorUserId,
      },
    });

    const integrations = await prisma.integration.findMany({
      where: { organizationId, provider: pid },
    });
    for (const intRow of integrations) {
      await prisma.integrationProjectBinding.deleteMany({
        where: { integrationId: intRow.id, projectId, organizationId },
      });
      if (disconnectIntegration && intRow.projectId === projectId) {
        await integrationService.disconnect({ organizationId, integrationId: intRow.id, actorUserId });
      }
    }

    if (audit) {
      await audit.log({
        organizationId,
        projectId,
        actorUserId,
        action: 'PROJECT_DATA_SOURCE_REMOVED',
        resourceType: 'project',
        resourceId: projectId,
        metadata: { provider: pid, disconnectIntegration },
      });
    }

    const profile = await getProjectDataSourceProfile({ projectId, organizationId });
    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.PROJECT_CAPABILITY_ASSESSMENT_UPDATED,
        organizationId,
        projectId,
        payload: { analysisMode: profile.analysisMode, removedProvider: pid },
      });
    }
    return profile;
  }

  async function toggleProjectSync({ organizationId, projectId, integrationId, isEnabled, actorUserId }) {
    const binding = await prisma.integrationProjectBinding.upsert({
      where: { integrationId_projectId: { integrationId, projectId } },
      update: { isEnabled: Boolean(isEnabled) },
      create: {
        organizationId,
        projectId,
        integrationId,
        isEnabled: Boolean(isEnabled),
      },
    });
    if (audit) {
      await audit.log({
        organizationId,
        projectId,
        actorUserId,
        action: isEnabled ? 'PROJECT_SOURCE_SYNC_ENABLED' : 'PROJECT_SOURCE_SYNC_DISABLED',
        resourceType: 'integration_project_binding',
        resourceId: binding.id,
        metadata: { integrationId, isEnabled: Boolean(isEnabled) },
      });
    }
    return binding;
  }

  async function completeOnboarding({ organizationId, projectId, onboardingStep = 7, actorUserId }) {
    const project = await prisma.project.findFirst({ where: { id: projectId, organizationId } });
    if (!project) throw new NotFoundError('Project not found');
    const profile = await getProjectDataSourceProfile({ projectId, organizationId });
    await prisma.project.update({
      where: { id: projectId },
      data: {
        onboardingStep,
        onboardingCompletedAt: onboardingStep >= 7 ? new Date() : project.onboardingCompletedAt,
        analysisMode: profile.analysisMode,
      },
    });
    if (eventBus) {
      await eventBus.publish({
        schemaVersion: EVENT_SCHEMA_VERSION,
        event: REALTIME_EVENTS.PROJECT_ONBOARDING_UPDATED,
        organizationId,
        projectId,
        payload: { step: onboardingStep, analysisMode: profile.analysisMode },
      });
    }
    return getProjectDataSourceProfile({ projectId, organizationId });
  }

  return {
    getProjectDataSourceProfile,
    saveSelections,
    removeSourceFromProject,
    toggleProjectSync,
    completeOnboarding,
  };
}
