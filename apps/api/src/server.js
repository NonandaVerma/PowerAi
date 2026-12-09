import http from 'node:http';
import { env } from './config/env.js';
import { getPrisma } from './config/prisma.js';
import { createEventBus } from './config/redis.js';
import { createAiClient } from './services/aiClient.js';
import { createTemporalClient } from './services/temporalClient.js';
import { attachWebSocketHub } from './websocket/hub.js';
import { createApp } from './app.js';

const prisma = getPrisma();
const eventBus = createEventBus(env.REDIS_URL);
const aiClient = createAiClient(env.AI_ENGINE_URL, env.INTERNAL_SERVICE_TOKEN);
const temporalClient = createTemporalClient({
  address: env.TEMPORAL_ADDRESS,
  namespace: env.TEMPORAL_NAMESPACE,
  taskQueue: env.TEMPORAL_TASK_QUEUE,
});

const app = createApp({ prisma, eventBus, aiClient, temporalClient });
const server = http.createServer(app);
const wsHub = attachWebSocketHub(server, eventBus, prisma);

server.listen(env.API_PORT, () => {
  console.log(`[powerai-api] listening on http://localhost:${env.API_PORT}`);
});

async function shutdown() {
  wsHub.close();
  await temporalClient.close();
  await eventBus.close();
  await prisma.$disconnect();
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
