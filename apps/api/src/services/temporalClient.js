import {
  Client,
  Connection,
  ScheduleOverlapPolicy,
  WorkflowExecutionAlreadyStartedError,
  WorkflowNotFoundError,
} from '@temporalio/client';
import { env } from '../config/env.js';

export function buildLoopWorkflowId(loopId) {
  return `improvement-loop-${loopId}`;
}

export function buildLoopScheduleId(loopId) {
  return `schedule-loop-${loopId}`;
}

export function createTemporalClient({
  address = env.TEMPORAL_ADDRESS,
  namespace = env.TEMPORAL_NAMESPACE,
  taskQueue = env.TEMPORAL_TASK_QUEUE,
} = {}) {
  let connectionPromise = null;
  let clientInstance = null;

  async function getClient() {
    if (clientInstance) return clientInstance;
    if (!connectionPromise) {
      connectionPromise = Connection.connect({ address }).catch((err) => {
        connectionPromise = null;
        throw err;
      });
    }
    const connection = await connectionPromise;
    clientInstance = new Client({ connection, namespace });
    return clientInstance;
  }

  async function ensureSchedule(client, loop) {
    const scheduleId = buildLoopScheduleId(loop.id);
    const cron = loop.scheduleCron || '*/15 * * * *';
    try {
      const existing = client.schedule.getHandle(scheduleId);
      await existing.describe();
      await existing.update((prev) => ({
        ...prev,
        spec: { cronExpressions: [cron] },
        state: { ...prev.state, paused: false },
      }));
      return { scheduleId, updated: true };
    } catch {
      await client.schedule.create({
        scheduleId,
        spec: { cronExpressions: [cron] },
        policies: { overlap: ScheduleOverlapPolicy.SKIP },
        action: {
          type: 'startWorkflow',
          workflowType: 'improvementLoopWorkflow',
          taskQueue,
          workflowId: `scheduled-tick-${loop.id}`,
          args: [
            {
              loopId: loop.id,
              goalId: loop.goalId,
              projectId: loop.projectId,
              organizationId: loop.organizationId,
              scheduleCron: cron,
              requiresApproval: loop.approvalPolicy?.requireHumanApprovalForPr ?? true,
            },
          ],
        },
        state: { paused: true, note: 'Managed alongside persistent ImprovementLoopWorkflow' },
      });
      return { scheduleId, created: true };
    }
  }

  return {
    async health() {
      try {
        const client = await getClient();
        await client.connection.ensureConnected();
        return { status: 'connected', address, namespace, taskQueue };
      } catch (err) {
        return { status: 'unreachable', address, error: err.message };
      }
    },

    async startImprovementLoopWorkflow(loop) {
      const client = await getClient();
      const workflowId = buildLoopWorkflowId(loop.id);

      // Check if an active RUNNING workflow already exists to prevent duplicates
      try {
        const existingHandle = client.workflow.getHandle(workflowId);
        const desc = await existingHandle.describe();
        if (desc.status?.name === 'RUNNING') {
          await existingHandle.signal('resumeLoop', { reason: 'Idempotent reactivate' }).catch(() => {});
          return { workflowId, runId: desc.runId, alreadyRunning: true };
        }
      } catch (err) {
        if (!(err instanceof WorkflowNotFoundError)) {
          // ignore not-found and proceed to start
        }
      }

      try {
        const handle = await client.workflow.start('improvementLoopWorkflow', {
          workflowId,
          taskQueue,
          args: [
            {
              loopId: loop.id,
              goalId: loop.goalId,
              projectId: loop.projectId,
              organizationId: loop.organizationId,
              scheduleCron: loop.scheduleCron || '*/15 * * * *',
              requiresApproval: loop.approvalPolicy?.requireHumanApprovalForPr ?? true,
            },
          ],
        });
        await ensureSchedule(client, loop).catch(() => {});
        return { workflowId: handle.workflowId, runId: handle.firstExecutionRunId, alreadyRunning: false };
      } catch (err) {
        if (err instanceof WorkflowExecutionAlreadyStartedError) {
          const handle = client.workflow.getHandle(workflowId);
          const desc = await handle.describe();
          return { workflowId, runId: desc.runId, alreadyRunning: true };
        }
        throw err;
      }
    },

    async signalTelemetry(loopId, payload) {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal('telemetryReceived', payload);
      return { signaled: true, workflowId: buildLoopWorkflowId(loopId) };
    },

    async signalIntegrationEvent(loopId, payload) {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal('integrationEventReceived', payload);
      return { signaled: true, workflowId: buildLoopWorkflowId(loopId) };
    },

    async signalManualRun(loopId, payload = {}) {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal('manualTrigger', payload);
      return { signaled: true, workflowId: buildLoopWorkflowId(loopId) };
    },

    async signalCancelExecution(loopId, payload = {}) {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal('cancelExecution', payload);
      return { signaled: true, workflowId: buildLoopWorkflowId(loopId) };
    },

    async pauseLoopWorkflow(loopId, reason = 'Paused by operator') {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal('pauseLoop', { reason });
      try {
        await client.schedule.getHandle(buildLoopScheduleId(loopId)).pause(reason);
      } catch {
        // schedule may not exist yet
      }
      return { paused: true };
    },

    async resumeLoopWorkflow(loopId, reason = 'Resumed by operator') {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal('resumeLoop', { reason });
      try {
        await client.schedule.getHandle(buildLoopScheduleId(loopId)).unpause(reason);
      } catch {
        // schedule may not exist yet
      }
      return { resumed: true };
    },

    async cancelLoopWorkflow(loopId, reason = 'Cancelled by operator') {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      try {
        await handle.signal('cancelLoop', { reason });
      } catch {
        // if signal fails, fall back to cancel
      }
      try {
        await handle.cancel();
      } catch {
        // already closed or not found
      }
      try {
        await client.schedule.getHandle(buildLoopScheduleId(loopId)).delete();
      } catch {
        // schedule may not exist
      }
      return { cancelled: true };
    },

    async updateLoopSchedule(loopId, scheduleCron, requiresApproval, scheduleEnabled = true) {
      const client = await getClient();
      const scheduleId = buildLoopScheduleId(loopId);
      try {
        const schedHandle = client.schedule.getHandle(scheduleId);
        await schedHandle.update((prev) => ({
          ...prev,
          spec: { cronExpressions: [scheduleCron] },
          state: { ...prev.state, paused: !scheduleEnabled },
        }));
      } catch {
        // schedule created lazily on start if missing
      }
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal('configurationUpdated', { scheduleCron, requiresApproval, scheduleEnabled }).catch(() => {});
      return { scheduleId, scheduleCron, scheduleEnabled };
    },

    async signalApprovalDecision(loopId, approved, payload) {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal(approved ? 'approvalGranted' : 'approvalRejected', payload);
      return { signaled: true };
    },

    async signalSolutionDecision(loopId, selected, payload) {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal(selected ? 'solutionSelected' : 'solutionRejected', payload);
      return { signaled: true };
    },

    async signalDeploymentUpdated(loopId, payload) {
      const client = await getClient();
      const handle = client.workflow.getHandle(buildLoopWorkflowId(loopId));
      await handle.signal('deploymentUpdated', payload);
      return { signaled: true };
    },

    async getLoopWorkflowStatus(loopId) {
      const client = await getClient();
      const workflowId = buildLoopWorkflowId(loopId);
      try {
        const handle = client.workflow.getHandle(workflowId);
        const description = await handle.describe();
        let queryState = null;
        if (description.status?.name === 'RUNNING') {
          queryState = await handle.query('getLoopWorkflowState').catch(() => null);
        }
        return {
          exists: true,
          workflowId,
          runId: description.runId,
          temporalStatus: description.status?.name || 'UNKNOWN',
          startTime: description.startTime,
          closeTime: description.closeTime || null,
          state: queryState,
        };
      } catch (err) {
        if (err instanceof WorkflowNotFoundError) {
          return { exists: false, workflowId, temporalStatus: 'NOT_FOUND', state: null };
        }
        throw err;
      }
    },

    async close() {
      if (connectionPromise) {
        const conn = await connectionPromise.catch(() => null);
        if (conn) await conn.close().catch(() => {});
        connectionPromise = null;
        clientInstance = null;
      }
    },
  };
}
