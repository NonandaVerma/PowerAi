import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { NativeConnection, Worker } from '@temporalio/worker';
import { temporalConfig } from '../config/temporal.config';
import { closeWorkerClients } from '../services/db';
import * as loopActivities from '../activities/loop.activities';
import * as telemetryActivities from '../activities/telemetry.activities';
import * as investigationActivities from '../activities/investigation.activities';
import * as suggestionsActivities from '../activities/suggestions.activities';
import * as solutionsActivities from '../activities/solutions.activities';
import * as codingActivities from '../activities/coding.activities';
import * as reflectionActivities from '../activities/reflection.activities';
import * as integrationsActivities from '../activities/integrations.activities';

async function main() {
  let workerReady = false;
  let workerState = 'STARTING';

  const healthServer = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(workerReady ? 200 : 503, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          service: 'powerai-temporal-worker',
          ready: workerReady,
          state: workerState,
          namespace: temporalConfig.TEMPORAL_NAMESPACE,
          taskQueue: temporalConfig.TEMPORAL_TASK_QUEUE,
          temporalAddress: temporalConfig.TEMPORAL_ADDRESS,
        })
      );
      return;
    }
    res.writeHead(404);
    res.end();
  });

  healthServer.listen(temporalConfig.TEMPORAL_WORKER_HEALTH_PORT, () => {
    console.log(
      `[temporal-worker] health endpoint listening on http://localhost:${temporalConfig.TEMPORAL_WORKER_HEALTH_PORT}/health`
    );
  });

  const connection = await NativeConnection.connect({
    address: temporalConfig.TEMPORAL_ADDRESS,
  });

  const tsWorkflow = path.resolve(__dirname, '../workflows/improvementLoop.workflow.ts');
  const jsWorkflow = path.resolve(__dirname, '../workflows/improvementLoop.workflow.js');
  const workflowsPath = fs.existsSync(tsWorkflow) ? tsWorkflow : jsWorkflow;

  const worker = await Worker.create({
    connection,
    namespace: temporalConfig.TEMPORAL_NAMESPACE,
    taskQueue: temporalConfig.TEMPORAL_TASK_QUEUE,
    workflowsPath,
    activities: {
      ...loopActivities,
      ...telemetryActivities,
      ...investigationActivities,
      ...suggestionsActivities,
      ...solutionsActivities,
      ...codingActivities,
      ...reflectionActivities,
      ...integrationsActivities,
    },
  });

  workerReady = true;
  workerState = 'RUNNING';
  console.log(
    `[temporal-worker] connected to ${temporalConfig.TEMPORAL_ADDRESS} (ns=${temporalConfig.TEMPORAL_NAMESPACE}, queue=${temporalConfig.TEMPORAL_TASK_QUEUE})`
  );

  let shuttingDown = false;
  async function shutdown(signal: string) {
    if (shuttingDown) return;
    shuttingDown = true;
    workerReady = false;
    workerState = 'SHUTTING_DOWN';
    console.log(`[temporal-worker] received ${signal}, shutting down gracefully...`);
    try {
      worker.shutdown();
    } catch {
      // worker may already be stopping
    }
    await closeWorkerClients();
    healthServer.close();
  }

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  try {
    await worker.run();
  } finally {
    await connection.close();
    await closeWorkerClients();
    healthServer.close();
    console.log('[temporal-worker] stopped.');
  }
}

main().catch((err) => {
  console.error('[temporal-worker] fatal error:', err);
  process.exit(1);
});
