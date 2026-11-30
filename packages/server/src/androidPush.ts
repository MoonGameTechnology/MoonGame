import { z } from 'zod';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Identity } from './matchApi';
import type { PushStore, AndroidPushSubscription } from './store';
import { PUSH_KINDS } from './store/types';
import type { PushNoticePayload } from './pushRule';
import type { SendPushResult } from './push';
import { slidingWindowIpLimiter } from './rateLimit';

export interface RuStorePushConfig { projectId: string; serviceToken: string; player: boolean }

export function ruStorePushFromEnv(env: NodeJS.ProcessEnv): Map<string, RuStorePushConfig> | undefined {
  const projects = new Map<string, RuStorePushConfig>();
  for (const [projectId, serviceToken] of [
    [env.RUSTORE_PUSH_PROJECT_ID, env.RUSTORE_PUSH_SERVICE_TOKEN],
    [env.RUSTORE_STORE_PUSH_PROJECT_ID, env.RUSTORE_STORE_PUSH_SERVICE_TOKEN],
  ]) {
    if (projectId && /^[a-zA-Z0-9_-]{1,128}$/.test(projectId) && serviceToken)
      projects.set(projectId, { projectId, serviceToken, player: projectId === env.RUSTORE_PUSH_PROJECT_ID });
  }
  return projects.size ? projects : undefined;
}

export async function sendAndroidPush(projects: ReadonlyMap<string, RuStorePushConfig>, sub: AndroidPushSubscription,
  payload: PushNoticePayload, request: typeof fetch = fetch): Promise<SendPushResult> {
  const cfg = projects.get(sub.projectId);
  if (!cfg) return { ok: false, gone: false };
  const response = await request(`https://vkpns.rustore.ru/v1/projects/${cfg.projectId}/messages:send`, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(8000),
    headers: { authorization: `Bearer ${cfg.serviceToken}`, 'content-type': 'application/json' },
    body: JSON.stringify({ message: { token: sub.token, android: { ttl: '3600s' }, data: {
      binding: sub.binding, key: payload.key, matchId: payload.matchId, more: String(payload.more),
    } } }),
  });
  if (response.ok) return { ok: true };
  if (response.status === 404) {
    const error = await response.json().catch(() => null) as { error?: { status?: string } } | null;
    return { ok: false, gone: ['NOT_FOUND', 'UNREGISTERED'].includes(error?.error?.status ?? '') };
  }
  return { ok: false, gone: false };
}

const device = z.object({ installation: z.string().uuid(), binding: z.string().uuid() });
const token = z.string().min(1).max(2048).regex(/^[!-~]+$/);
const registration = device.extend({ token, projectId: z.string().max(128),
  kinds: z.array(z.enum(PUSH_KINDS)).max(PUSH_KINDS.length).refine(k => new Set(k).size === k.length) });

export function registerAndroidPush(app: FastifyInstance, store: PushStore, projects: ReadonlyMap<string, RuStorePushConfig> | undefined,
  identify: (req: FastifyRequest) => Promise<Identity | null>): void {
  const limited = slidingWindowIpLimiter({ now: Date.now, max: 100, windowMs: 60_000, maxIps: 10000 });
  app.register(async scope => {
    scope.addHook('onRequest', async (req, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (limited(req.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    });
    scope.get('/config', () => ({
      projectIds: [...(projects?.keys() ?? [])],
      playerProjectId: [...(projects?.values() ?? [])].find(project => project.player)?.projectId ?? '',
    }));
    if (!projects?.size) return;
    scope.post('/rotate', { bodyLimit: 4096 }, async (req, reply) => {
      const parsed = device.extend({ token }).strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'E_BAD_SUBSCRIPTION' });
      const d = parsed.data;
      // The per-consent capability can rotate only this installation's delivery token.
      await store.rotateAndroid(d.installation, d.binding, d.token);
      return { ok: true };
    });
    scope.post('/subscribe', { bodyLimit: 4096 }, async (req, reply) => {
      const who = await identify(req);
      if (!who) return reply.code(401).send({ error: 'E_AUTH' });
      const parsed = registration.strict().safeParse(req.body);
      if (!parsed.success || !projects.has(parsed.data.projectId))
        return reply.code(400).send({ error: 'E_BAD_SUBSCRIPTION' });
      const { projectId, installation, binding, token, kinds } = parsed.data;
      await store.saveAndroid(who.accountId, { projectId, installation, binding, token, kinds });
      return { ok: true };
    });
    scope.post('/status', { bodyLimit: 512 }, async (req, reply) => {
      const who = await identify(req);
      if (!who) return reply.code(401).send({ error: 'E_AUTH' });
      const parsed = device.strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'E_BAD_SUBSCRIPTION' });
      const active = (await store.androidFor(who.accountId)).find(s =>
        s.installation === parsed.data.installation && s.binding === parsed.data.binding);
      return { kinds: active?.kinds ?? null };
    });
    scope.post('/unsubscribe', { bodyLimit: 512 }, async (req, reply) => {
      const who = await identify(req);
      if (!who) return reply.code(401).send({ error: 'E_AUTH' });
      const parsed = device.strict().safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: 'E_BAD_SUBSCRIPTION' });
      await store.removeAndroid(who.accountId, parsed.data.installation, parsed.data.binding);
      return { ok: true };
    });
  }, { prefix: '/push/android' });
}
