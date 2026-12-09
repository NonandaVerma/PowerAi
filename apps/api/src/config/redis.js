import { EventEmitter } from 'node:events';
import Redis from 'ioredis';
import { env } from './env.js';

/**
 * Event bus backed by Redis pub/sub when available, falling back to an
 * in-process EventEmitter in local/test runs without a Redis daemon.
 */
export function createEventBus(redisUrl = env.REDIS_URL) {
  const localBus = new EventEmitter();
  let pub = null;
  let sub = null;
  let connected = false;

  if (process.env.NODE_ENV !== 'test') {
    try {
      pub = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 });
      sub = new Redis(redisUrl, { lazyConnect: true, maxRetriesPerRequest: 1 });
      pub.on('error', () => {});
      sub.on('error', () => {});

      Promise.all([pub.connect(), sub.connect()])
        .then(async () => {
          connected = true;
          await sub.subscribe('powerai:events');
          sub.on('message', (_channel, raw) => {
            try {
              localBus.emit('event', JSON.parse(raw));
            } catch {
              // ignore malformed pubsub messages
            }
          });
        })
        .catch(() => {
          connected = false;
        });
    } catch {
      connected = false;
    }
  }

  return {
    isRedisConnected: () => connected,
    async publish(event) {
      const payload = { ...event, timestamp: event.timestamp || new Date().toISOString() };
      if (connected && pub) {
        await pub.publish('powerai:events', JSON.stringify(payload));
      } else {
        localBus.emit('event', payload);
      }
      return payload;
    },
    subscribe(listener) {
      localBus.on('event', listener);
      return () => localBus.off('event', listener);
    },
    async close() {
      if (pub) await pub.quit().catch(() => {});
      if (sub) await sub.quit().catch(() => {});
    },
  };
}
