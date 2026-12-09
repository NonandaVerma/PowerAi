import { WebSocketServer } from 'ws';
import { verifyAccessToken } from '../middleware/auth.js';

export function attachWebSocketHub(server, eventBus, prisma) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const clients = new Set();

  wss.on('connection', async (ws, req) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      const token = url.searchParams.get('token');
      if (!token) {
        ws.close(4001, 'Missing authentication token');
        return;
      }
      const claims = verifyAccessToken(token);
      const memberships = await prisma.organizationMember.findMany({
        where: { userId: claims.sub },
        select: { organizationId: true },
      });
      const orgIds = new Set(memberships.map((m) => m.organizationId));
      const client = { ws, userId: claims.sub, orgIds };
      clients.add(client);

      ws.send(JSON.stringify({ event: 'CONNECTED', timestamp: new Date().toISOString() }));
      ws.on('close', () => clients.delete(client));
    } catch {
      ws.close(4001, 'Unauthorized');
    }
  });

  const unsubscribe = eventBus.subscribe((event) => {
    const serialized = JSON.stringify(event);
    for (const client of clients) {
      if (client.ws.readyState === 1 && (!event.organizationId || client.orgIds.has(event.organizationId))) {
        client.ws.send(serialized);
      }
    }
  });

  return {
    close() {
      unsubscribe();
      wss.close();
    },
  };
}
