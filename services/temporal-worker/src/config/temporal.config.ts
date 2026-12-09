import path from 'node:path';
import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });
dotenv.config();

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  TEMPORAL_ADDRESS: z.string().default('localhost:7233'),
  TEMPORAL_NAMESPACE: z.string().default('default'),
  TEMPORAL_TASK_QUEUE: z.string().default('powerai-improvement-loops'),
  TEMPORAL_WORKER_HEALTH_PORT: z.coerce.number().int().positive().default(8090),
  DATABASE_URL: z.string().default('postgresql://powerai:powerai@localhost:5432/powerai?schema=public'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  AI_ENGINE_URL: z.string().default('http://localhost:8001'),
  INTERNAL_SERVICE_TOKEN: z.string().min(8).default('dev-internal-service-token-change-in-production'),
});

export function loadTemporalConfig(overrides: Record<string, string | undefined> = {}) {
  return configSchema.parse({ ...process.env, ...overrides });
}

export const temporalConfig = loadTemporalConfig();
