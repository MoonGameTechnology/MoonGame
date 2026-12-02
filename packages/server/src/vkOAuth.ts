import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import type { UserStore } from './store/types';
import { sessionFingerprint, type AuthApiDeps } from './authApi';
import { returnToAndroid } from './oauthAndroidReturn';
import { slidingWindowIpLimiter } from './rateLimit';

const VK = 'https://id.vk.ru';
const GAME = 'https://playaverion.com';
const apps = new Set(['com.playaverion.galacticwar', 'com.voiddominion.player', 'com.voiddominion.prototype']);
const audience = 'averion-vk-registration';
const bounded = (x: unknown, max: number): x is string =>
  typeof x === 'string' && x.length > 0 && x.length <= max && /^[!-~]+$/.test(x);

export function vkLoginConfig(env: NodeJS.ProcessEnv) {
  const clientId = env.VK_ID_CLIENT_ID?.trim();
  if (!clientId || !/^[1-9]\d{0,15}$/.test(clientId) || !env.AUTH_JWT_SECRET) return null;
  const key = createHash('sha256').update(audience + '\0').update(env.AUTH_JWT_SECRET).digest();
  return { clientId, key };
}
type Config = NonNullable<ReturnType<typeof vkLoginConfig>>;
export function vkRegistrationVerifier(config: Config) {
  return async (ticket: string) => {
    try {
      const { payload } = await jwtVerify(ticket, config.key, { algorithms: ['HS256'], audience });
      return payload.iss === config.clientId && typeof payload.sub === 'string' && /^\d{1,20}$/.test(payload.sub)
        ? payload.sub : null;
    } catch { return null; }
  };
}

export function registerVkLogin(app: FastifyInstance, config: Config, users: UserStore,
  signSession: AuthApiDeps['signSession'], fetchToken: typeof fetch = fetch) {
  const flows = new Map<string, { challenge: string; app?: string; expires: number }>();
  const limited = slidingWindowIpLimiter({ now: Date.now, max: 40, windowMs: 60_000 });
  const redirect = GAME + '/auth/vk/callback';
  const failure = { error: 'E_VK_AUTH' };
  function prune() {
    const now = Date.now();
    for (const [state, flow] of flows) {
      if (flow.expires > now) break;
      flows.delete(state);
    }
  }

  app.post('/auth/vk/begin', { bodyLimit: 512 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (limited(request.ip)) return reply.code(429).send(failure);
    const { challenge, app: mobile } = (request.body ?? {}) as { challenge?: unknown; app?: unknown };
    if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) ||
        (mobile !== undefined && (typeof mobile !== 'string' || !apps.has(mobile)))) return reply.code(400).send(failure);
    prune();
    if (flows.size >= 4096) return reply.code(429).send(failure);
    const state = randomBytes(32).toString('base64url');
    flows.set(state, { challenge, app: mobile as string | undefined, expires: Date.now() + 10 * 60_000 });
    const url = new URL('/authorize', VK);
    url.search = new URLSearchParams({ client_id: config.clientId, response_type: 'code',
      code_challenge_method: 'S256', code_challenge: challenge, scope: 'vkid.personal_info',
      redirect_uri: redirect, state }).toString();
    return { url: url.href, state };
  });

  app.get('/auth/vk/callback', async (request, reply) => {
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer');
    const { state, code, device_id, error } = request.query as Record<string, unknown>;
    prune();
    const flow = typeof state === 'string' ? flows.get(state) : undefined;
    if (!flow || typeof state !== 'string') return reply.code(400).send(failure);
    const params = new URLSearchParams({ state });
    if (error || !bounded(code, 2048) || !bounded(device_id, 512)) {
      flows.delete(state);
      params.set('error', error === 'access_denied' ? 'denied' : 'unavailable');
    } else {
      params.set('code', code);
      params.set('device_id', device_id);
    }
    if (!flow.app) return reply.redirect(GAME + '/#vk=return&' + params, 302);
    const link = 'intent://vk/return?' + params + '#Intent;scheme=averion;package=' + flow.app + ';end';
    return returnToAndroid(reply, link);
  });

  app.post('/auth/vk/exchange', { bodyLimit: 4096 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (limited(request.ip)) return reply.code(429).send(failure);
    const { state, verifier, code, device_id } = (request.body ?? {}) as Record<string, unknown>;
    prune();
    const flow = typeof state === 'string' ? flows.get(state) : undefined;
    if (!flow || typeof state !== 'string' || typeof verifier !== 'string' || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier) ||
        createHash('sha256').update(verifier).digest('base64url') !== flow.challenge ||
        !bounded(code, 2048) || !bounded(device_id, 512)) return reply.code(400).send(failure);
    flows.delete(state);
    try {
      const response = await fetchToken(VK + '/oauth2/auth', { method: 'POST', redirect: 'error',
        signal: AbortSignal.timeout(10_000), body: new URLSearchParams({ grant_type: 'authorization_code',
          client_id: config.clientId, redirect_uri: redirect, state, code, code_verifier: verifier, device_id }) });
      if (!response.ok) return reply.code(401).send(failure);
      const data = await response.json() as { state?: unknown; user_id?: unknown; access_token?: unknown };
      if (data.state !== state || typeof data.access_token !== 'string' || !data.access_token ||
          (typeof data.user_id !== 'string' && !Number.isSafeInteger(data.user_id)) ||
          !/^[1-9]\d{0,19}$/.test(String(data.user_id))) return reply.code(401).send(failure);
      const subject = String(data.user_id);
      const user = await users.findByVkId(subject);
      if (user) return { login: user.login, token: await signSession(user.userId, user.login, sessionFingerprint(user)) };
      const ticket = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(subject)
        .setIssuer(config.clientId).setAudience(audience).setIssuedAt().setExpirationTime('10m').sign(config.key);
      return { ticket };
    } catch { return reply.code(503).send(failure); }
  });
}
