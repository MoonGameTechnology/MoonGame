import { authClient } from './authTransport';
import { fork, type ChildProcess } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import type { AuthApiDeps } from './authApi';

export interface AuthHooks {
  registered(accountId: string): Promise<void>;
  revoked(accountId: string): Promise<void>;
  audit?: AuthApiDeps['securityAudit'];
}

export interface AuthRequest {
  id: number;
  method: 'GET' | 'POST';
  url: string;
  ip: string;
  authorization?: string;
  payload?: string;
}

export interface AuthResponse {
  id: number;
  status: number;
  body: string;
  headers: Record<string, string>;
  identified?: string;
  registered?: string;
  revoked?: string;
}

// Keep the original route names for per-route security auditing and request limits.
const routes = [
  ['GET', 'registration/captcha'], ['POST', 'registration/code', 1024],
  ['POST', 'register'], ['POST', 'login'], ['POST', 'refresh'], ['POST', 'logout'],
  ['POST', 'recover'], ['POST', 'reset'], ['POST', 'change-password'], ['POST', 'delete-account'],
  ['POST', 'vk/begin', 512], ['GET', 'vk/callback'], ['POST', 'vk/exchange'],
  ['GET', 'discord'], ['GET', 'discord/callback'], ['POST', 'discord/mobile'],
  ['POST', 'discord/commander', 3072],
] as const;

export function registerAuthGateway(app: FastifyInstance, hooks: AuthHooks, entry: URL) {
  if (process.env.AUTH_MODE && process.env.AUTH_MODE !== 'gateway') throw Error('E_AUTH_MODE');
  const remote = process.env.AUTH_MODE === 'gateway' ? authClient() : null;
  let child: ChildProcess | undefined;
  let closing = false;
  let sequence = 0;
  let restart: NodeJS.Timeout | undefined;
  const pending = new Map<number, (response?: AuthResponse) => void>();

  function start(ready?: () => void) {
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(AUTH_|SMTP_|DISCORD_|VK_ID_|PGSSL|SSL_CERT_|NODE_EXTRA_CA_CERTS$|PROD$|DATABASE_URL$|PUBLIC_RELEASE$|SESSION_TTL_SEC$|RESET_BASE_URL$|ALLOWED_ORIGINS$|ACCOUNT_DELETION_ENABLED$)/.test(key)));
    const service = fork(entry, [], { env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    child = service;
    const startup = setTimeout(() => service.kill(), 10_000);
    function disconnected() {
      if (child !== service) return;
      clearTimeout(startup);
      child = undefined;
      for (const complete of pending.values()) complete();
      if (!closing) {
        process.stderr.write('E_AUTH_SERVICE_OFFLINE\n');
        restart = setTimeout(() => start(ready), 3000);
      }
    }
    service.once('exit', disconnected);
    service.once('error', disconnected);
    service.once('disconnect', disconnected);
    service.on('message', (response: AuthResponse | { ready: true }) => {
      if (child !== service) return;
      if ('ready' in response) {
        clearTimeout(startup);
        ready?.();
      } else pending.get(response.id)?.(response);
    });
  }

  function dispatch(request: AuthRequest): Promise<AuthResponse | undefined> {
    if (remote) return remote.send(request);
    const service = child;
    if (!service?.connected || pending.size >= 24) return Promise.resolve(undefined);
    return new Promise(resolve => {
      const timer = setTimeout(() => {
        pending.get(request.id)?.();
      }, 30_000);
      pending.set(request.id, response => {
        clearTimeout(timer);
        pending.delete(request.id);
        resolve(response);
      });
      service.send(request, error => {
        if (error) pending.get(request.id)?.();
      });
    });
  }

  app.addHook('onReady', async () => {
    if (remote) return;
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => {
        closing = true;
        clearTimeout(restart);
        child?.kill();
        reject(new Error('E_AUTH_SERVICE_STARTUP'));
      }, 9000);
      start(() => { clearTimeout(deadline); resolve(); });
    });
  });
  app.addHook('onClose', async () => {
    closing = true;
    clearTimeout(restart);
    remote?.close();
    if (child?.connected) child.disconnect();
  });
  for (const [method, path, limit] of routes) {
    const url = '/auth/' + path;
    app.route({ method, url, bodyLimit: limit ?? 4096, async handler(request, reply) {
      reply.header('Cache-Control', 'no-store');
      const query = request.url.indexOf('?');
      const response = await dispatch({
        id: ++sequence, method, url: query < 0 ? url : url + request.url.slice(query),
        ip: request.ip, authorization: request.headers.authorization,
        payload: JSON.stringify(request.body),
      });
      if (!response) return reply.code(503).header('Retry-After', '1').send({ error: 'E_AUTH_BUSY' });
      if (response.identified) hooks.audit?.identify(request, response.identified);
      if (response.revoked) {
        try { await hooks.revoked(response.revoked); }
        catch { request.log.error({ code: 'E_REVOKE_CONNECTIONS' }); }
      }
      if (response.registered) {
        try { await hooks.registered(response.registered); }
        catch { request.log.error({ code: 'E_REGISTRATION_REWARD' }); }
      }
      return reply.headers(response.headers).code(response.status).send(response.body);
    } });
  }
}
