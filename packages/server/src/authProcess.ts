import { AsyncLocalStorage } from 'node:async_hooks';
import Fastify from 'fastify';
import pg from 'pg';
import type { AuthRequest, AuthResponse, AuthHooks } from './authGateway';
import { PostgresUserStore } from './store/postgres/accounts';

// The service has no listening socket. Only the supervising game host has the IPC endpoint.
export async function serveAuth(mount: (app: ReturnType<typeof Fastify>, users: PostgresUserStore, hooks: AuthHooks) => void) {
  if (!process.send || !process.env.DATABASE_URL) throw new Error('E_AUTH_CONFIG');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 5000 });
  const app = Fastify({ logger: false });
  const scope = new AsyncLocalStorage<AuthResponse>();
  mount(app, new PostgresUserStore(pool), {
    registered: async id => { scope.getStore()!.registered = id; },
    revoked: async id => { scope.getStore()!.revoked = id; },
    audit: { identify: (_, id) => { scope.getStore()!.identified = id; } },
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'E_NOT_FOUND' }));
  app.setErrorHandler((_error, _request, reply) => reply.code(503).send({ error: 'E_AUTH_UNAVAILABLE' }));
  await app.ready();
  process.send({ ready: true });
  process.on('disconnect', async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
  process.on('message', (request: AuthRequest) => {
    const result: AuthResponse = { id: request.id, status: 503, headers: {}, body: '' };
    scope.run(result, async () => {
      try {
        const response = await app.inject({
          method: request.method, url: request.url, remoteAddress: request.ip,
          headers: {
            ...(request.authorization ? { authorization: request.authorization } : {}),
            ...(request.payload !== undefined ? { 'content-type': 'application/json' } : {}),
          },
          payload: request.payload,
        });
        result.status = response.statusCode;
        result.body = response.body;
        for (const key of ['content-type', 'location', 'referrer-policy', 'retry-after']) {
          const value = response.headers[key];
          if (typeof value === 'string') result.headers[key] = value;
        }
      } catch {
        result.body = JSON.stringify({ error: 'E_AUTH_UNAVAILABLE' });
        result.headers['content-type'] = 'application/json';
      }
      if (process.connected) process.send?.(result);
    }).catch(() => process.exit(1));
  });
}
