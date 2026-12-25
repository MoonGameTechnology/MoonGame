import { CredentialStore } from './credentialStore';
import { listenAuth } from './authTransport';
import { AsyncLocalStorage } from 'node:async_hooks';
import Fastify from 'fastify';
import pg from 'pg';
import type { AuthRequest, AuthResponse, AuthHooks } from './authGateway';
import { PostgresUserStore } from './store/postgres/accounts';

// Deployments without an isolated issuer keep the supervised IPC transport.
export async function serveAuth(mount: (app: ReturnType<typeof Fastify>, users: PostgresUserStore, hooks: AuthHooks) => void) {
  const isolated = process.env.AUTH_MODE === 'issuer';
  if (!process.env.DATABASE_URL || (isolated ? !process.env.AUTH_DATABASE_URL : !process.send))
    throw new Error('E_AUTH_CONFIG');
  const vault = isolated ? new pg.Pool({ connectionString: process.env.AUTH_DATABASE_URL, max: 3, connectionTimeoutMillis: 5000 }) : null;
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 5000 });
  const app = Fastify({ logger: false });
  const scope = new AsyncLocalStorage<AuthResponse>();
  mount(app, vault ? new CredentialStore(pool, vault) : new PostgresUserStore(pool), {
    registered: async id => { scope.getStore()!.registered = id; },
    revoked: async id => { scope.getStore()!.revoked = id; },
    audit: { identify: (_, id) => { scope.getStore()!.identified = id; } },
  });
  app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: 'E_NOT_FOUND' }));
  app.setErrorHandler((_error, _request, reply) => reply.code(503).send({ error: 'E_AUTH_UNAVAILABLE' }));
  await app.ready();
  function dispatch(request: AuthRequest) {
    const result: AuthResponse = { id: request.id, status: 503, headers: {}, body: '' };
    return scope.run(result, async () => {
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
      return result;
    });
  }

  if (vault) {
    const probe = async () => {
      const game = await pool.query("SELECT current_user='vd_identity' AND NOT has_table_privilege('matches','SELECT') AS ok");
      const db = await vault.query("SELECT current_user='vd_credentials' AND has_table_privilege('credentials','SELECT') AS ok");
      if (!game.rows[0]?.ok || !db.rows[0]?.ok) throw Error('E_AUTH_ROLE');
    };
    await probe();
    const server = await listenAuth(dispatch, probe);
    process.once('SIGTERM', () => {
      server.close().then(() => Promise.all([app.close(), pool.end(), vault.end()])).catch(() => process.exit(1));
    });
    return;
  }
  process.send!({ ready: true });
  process.on('disconnect', async () => {
    await app.close();
    await pool.end();
    process.exit(0);
  });
  process.on('message', (request: AuthRequest) => {
    dispatch(request).then(result => {
      if (process.connected) process.send?.(result);
    }).catch(() => process.exit(1));
  });
}
