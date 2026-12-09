import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config({ path: '../../.env' });
dotenv.config();

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  API_PORT: z.coerce.number().int().positive().default(4000),
  DATABASE_URL: z.string().default('postgresql://powerai:powerai@localhost:5432/powerai?schema=public'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  JWT_SECRET: z.string().min(16).default('dev-change-this-jwt-secret-minimum-32-characters-long'),
  JWT_REFRESH_SECRET: z.string().min(16).default('dev-change-this-refresh-secret-minimum-32-characters'),
  ENCRYPTION_MASTER_KEY: z
    .string()
    .regex(/^[0-9a-fA-F]{64}$/, 'ENCRYPTION_MASTER_KEY must be 64 hex chars (32 bytes)')
    .default('0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
  INTERNAL_SERVICE_TOKEN: z.string().min(8).default('dev-internal-service-token-change-in-production'),
  AI_ENGINE_URL: z.string().default('http://localhost:8001'),
  TEMPORAL_ADDRESS: z.string().default('localhost:7233'),
  TEMPORAL_NAMESPACE: z.string().default('default'),
  TEMPORAL_TASK_QUEUE: z.string().default('powerai-improvement-loops'),
  CORS_ORIGIN: z.string().default('http://localhost:3000'),
  GITHUB_WEBHOOK_SECRET: z.string().default('dev-github-webhook-secret'),
});

export function loadEnv(overrides = {}) {
  return envSchema.parse({ ...process.env, ...overrides });
}

export const env = loadEnv();
