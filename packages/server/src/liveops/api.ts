import { packs } from './fixture';
import Fastify, { type FastifyRequest } from 'fastify';
import rateLimit from '@fastify/rate-limit';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  caseId,
  details,
  hash,
  operation,
  personnel,
  players,
  testers,
  report,
  requireThat,
  Rejection,
  summary,
  uid,
  type Role,
} from './model';
import { feed } from './execution';
import { roles, lookup, type Action, type Command } from './workflow';
import type { PilotStore } from './store';

export const prefix = '/admin/liveops/v1';
const token = () => randomBytes(32).toString('hex');
export function credentials() {
  return {
    staff: new Map(personnel.map((role) => [token(), { role, csrf: token(), second: token() }])),
    game: new Map(players.map((id) => [token(), id])),
  };
}
type Keys = ReturnType<typeof credentials>;
function bearer(request: FastifyRequest) {
  const value = request.headers.authorization;
  requireThat(value && value.startsWith('Bearer '), 'E_SESSION', 401);
  return value.slice(7);
}
function service() {
  const app = Fastify({ bodyLimit: 16384, logger: false });
  app.register(rateLimit, { max: 180, timeWindow: 60000 });
  app.addHook('onRequest', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header(
      'Content-Security-Policy',
      "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
  });
  app.setErrorHandler((err, req, reply) => {
    const status =
      err instanceof Rejection
        ? err.status
        : err instanceof z.ZodError
          ? 400
          : typeof err === 'object' && err && 'statusCode' in err
            ? Number(err.statusCode)
            : 503;
    const code =
      err instanceof Rejection
        ? err.message
        : status === 429
          ? 'E_LIMIT'
          : status >= 500
            ? 'E_TEMPORARY'
            : 'E_INVALID';
    return reply.code(status).send({ code, traceId: uid() });
  });
  return app;
}
const paging = z.strictObject({
  limit: z.coerce.number().int().min(1).max(100).default(100),
  cursor: z.string().max(160).optional(),
});
function page(items: unknown[], query: unknown, owner: string) {
  const { limit, cursor } = paging.parse(query);
  const offset = cursor ? items.findIndex((_, i) => hash([owner, i]) === cursor) : 0;
  requireThat(offset >= 0);
  return {
    items: items.slice(offset, offset + limit),
    ...(offset + limit < items.length ? { next: hash([owner, offset + limit]) } : {}),
  };
}
export function staffApi(store: PilotStore, keys: Keys, origin: string, clock = Date.now) {
  const app = service();
  const issued = clock();
  const last = new Map<Role, number>();
  const proofs = new Map<string, number>();
  function session(req: FastifyRequest) {
    const access = keys.staff.get(bearer(req));
    requireThat(access, 'E_SESSION', 401);
    const now = clock();
    requireThat(
      now - issued < 8 * 3600000 && now - (last.get(access.role) ?? now) < 900000,
      'E_SESSION',
      401,
    );
    last.set(access.role, now);
    return access;
  }
  app.addHook('onRequest', async (req) => {
    requireThat('http://' + req.headers.host === origin, 'E_FORBIDDEN', 403);
    if (req.method === 'GET' && ['/', '/console.js', '/console.css'].includes(req.url)) return;
    const access = session(req);
    if (req.method !== 'GET') {
      requireThat(
        req.headers.origin === origin && req.headers['x-csrf-token'] === access.csrf,
        'E_FORBIDDEN',
        403,
      );
    }
  });
  app.get(prefix + '/monetization', async (req) => store.dashboard(session(req).role));
  app.post(prefix + '/monetization/exercise', async (req) =>
    store.exercise(session(req).role, z.uuid().parse(req.headers['idempotency-key']), req.body),
  );
  app.get(prefix + '/session', async (req) => {
    const { role, csrf } = session(req);
    return { role, csrf, caseId };
  });
  app.get(prefix + '/catalog', async (req) => ({
    policyVersion: 1,
    testers,
    prices: Object.fromEntries(packs.map((p) => [p.productId, p.price.amountMinor])),
    templates: operation.options.map((item) => {
      const kind = item.shape.kind.value;
      return {
        kind,
        schemaVersion: 1,
        available: true,
        schemaHash: hash(z.toJSONSchema(item)),
        allowedActions: Object.entries(roles)
          .filter(([, role]) => role === session(req).role)
          .map(([action]) => action),
      };
    }),
  }));
  app.get(prefix + '/operations', async (req) =>
    page(store.read().plans.reverse().map(summary), req.query, session(req).role),
  );
  app.get<{ Params: { id: string } }>(prefix + '/operations/:id', async (req, reply) => {
    const p = lookup(store.read(), req.params.id);
    return reply.header('ETag', JSON.stringify(String(p.version))).send(details(p));
  });
  app.get<{ Params: { id: string } }>(prefix + '/operations/:id/report', async (req) => {
    requireThat(session(req).role === 'auditor', 'E_FORBIDDEN', 403);
    const w = store.read();
    return report(w, lookup(w, req.params.id), clock());
  });
  app.get<{ Params: { id: string } }>(prefix + '/operations/:id/audit', async (req) => {
    requireThat(session(req).role === 'auditor', 'E_FORBIDDEN', 403);
    return page(store.history(req.params.id), req.query, 'audit:' + req.params.id);
  });
  app.get(prefix + '/safety', async (req, reply) => {
    requireThat(['responder', 'security_owner'].includes(session(req).role), 'E_FORBIDDEN', 403);
    const safety = store.read().safety;
    return reply.header('ETag', JSON.stringify(String(safety.version))).send(safety);
  });
  // Isolated pilot only. A second local credential stands in for the staff MFA provider.
  app.post(prefix + '/proof', async (req) => {
    const { role, second } = session(req);
    const { digest } = z
      .strictObject({ digest: z.string().regex(/^[a-f0-9]{64}$/) })
      .parse(req.body);
    requireThat(req.headers['x-pilot-confirm'] === second, 'E_FORBIDDEN', 403);
    const proof = token();
    for (const [id, expires] of proofs) if (expires <= clock()) proofs.delete(id);
    proofs.set(hash([role, digest, proof]), clock() + 120000);
    return { proof };
  });
  for (const action of Object.keys(roles) as Action[]) {
    const create = action === 'create';
    const safety = action === 'freeze' || action === 'unfreeze';
    const url = safety
      ? '/safety/' + action
      : '/operations' + (create ? '' : '/:id' + (action === 'revise' ? '' : '/' + action));
    app.route<{ Params: { id?: string } }>({
      method: action === 'revise' ? 'PUT' : 'POST',
      url: prefix + url,
      handler: async (req, reply) => {
        const actor = session(req).role;
        const key = z
          .string()
          .regex(/^[a-zA-Z0-9_-]{16,88}$/)
          .parse(req.headers['idempotency-key']);
        const version = create
          ? undefined
          : Number(
              z
                .string()
                .regex(/^"[1-9][0-9]{0,8}"$/)
                .parse(req.headers['if-match'])
                .slice(1, -1),
            );
        const cmd: Command = {
          actor,
          action,
          id: safety ? 'safety' : (req.params.id ?? ''),
          version,
          body: req.body,
          key,
        };
        const result = store.command(cmd, () => {
          const k = hash([actor, hash(cmd), req.headers['x-approval-proof']]);
          const expiry = proofs.get(k);
          proofs.delete(k);
          return expiry !== undefined && expiry > clock();
        });
        return reply
          .code(create ? 201 : 200)
          .header('ETag', JSON.stringify(String(result.version)))
          .send(result.data);
      },
    });
  }
  return app;
}
export function playerApi(store: PilotStore, keys: Keys, key: Buffer, clock = Date.now) {
  const app = service();
  function identify(req: FastifyRequest) {
    const player = keys.game.get(bearer(req));
    requireThat(player, 'E_SESSION', 401);
    return player;
  }
  app.get('/liveops/v1/feed', async (req) => {
    const player = identify(req);
    const q = z
      .strictObject({
        lang: z.enum(['ru', 'en']).default('ru'),
        clientBuild: z.coerce.number().int().positive().optional(),
        platform: z.enum(['android', 'web']).optional(),
        protocol: z.coerce.number().int().positive().default(1),
        templates: z.string().max(200).default(''),
      })
      .parse(req.query);
    return feed(
      store.read(),
      player,
      q.lang,
      q.protocol === 1 ? q.templates.split(',') : [],
      clock(),
      key,
    );
  });
  app.get('/mailbox', async (req) => {
    const wallet = store.read().wallets[identify(req)]!;
    return { letters: wallet.mailbox, warrants: wallet.warrants };
  });
  app.post<{ Params: { id: string } }>('/mailbox/:id/claim', async (req) =>
    store.claim(identify(req), req.params.id),
  );
  return app;
}
