import { readFileSync } from 'node:fs';
import { Agent, request } from 'node:https';
import Fastify from 'fastify';
import type { AuthRequest, AuthResponse } from './authGateway';

function tls() {
  const dir = process.env.AUTH_KEYS_DIR;
  if (!dir) throw Error('E_AUTH_TLS');
  return {
    key: readFileSync(dir + '/tls.key'), cert: readFileSync(dir + '/tls.crt'),
    ca: readFileSync(dir + '/ca.crt'), rejectUnauthorized: true, minVersion: 'TLSv1.3' as const,
  };
}

// A dedicated CA issues only the issuer server certificate and the game client certificate.
export function authClient() {
  const agent = new Agent({ ...tls(), keepAlive: true, maxSockets: 24 });
  let active = 0;
  async function send(input: AuthRequest): Promise<AuthResponse | undefined> {
    if (active >= 24) return undefined;
    active++;
    try {
      return await new Promise<AuthResponse | undefined>(resolve => {
        const call = request({
          agent, hostname: process.env.AUTH_HOST || 'auth', port: 9443, servername: 'auth',
          method: 'POST', path: '/dispatch', headers: { 'content-type': 'application/json' },
          signal: AbortSignal.timeout(30000),
        }, response => {
          let body = '';
          response.setEncoding('utf8');
          response.on('error', () => resolve(undefined));
          response.on('data', chunk => {
            body += chunk;
            if (body.length > 65536) response.destroy(Error('E_AUTH_RESPONSE'));
          });
          response.on('end', () => {
            try {
              const result = JSON.parse(body) as AuthResponse;
              resolve(response.statusCode === 200 && result.id === input.id ? result : undefined);
            } catch { resolve(undefined); }
          });
        });
        call.on('error', () => resolve(undefined));
        call.end(JSON.stringify(input));
      });
    } catch { return undefined; }
    finally { active--; }
  }
  return { send, close: () => agent.destroy() };
}

export async function listenAuth(dispatch: (input: AuthRequest) => Promise<AuthResponse>, probe: () => Promise<void>) {
  const server = Fastify({
    https: { ...tls(), requestCert: true }, bodyLimit: 65536, logger: false,
    requestTimeout: 15000, connectionTimeout: 35000,
  });
  server.setErrorHandler((_error, _request, reply) => reply.code(503).send({ error: 'E_AUTH_UNAVAILABLE' }));
  server.get('/ready', async () => { await probe(); return { ok: true }; });
  server.post<{ Body: AuthRequest }>('/dispatch', async (req, reply) => {
    const input = req.body;
    if (!input || !Number.isSafeInteger(input.id) || !['POST', 'GET'].includes(input.method) ||
        typeof input.ip !== 'string' || typeof input.url !== 'string' || !input.url.startsWith('/auth/'))
      return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    return dispatch(input);
  });
  await server.listen({ host: process.env.AUTH_BIND || '0.0.0.0', port: 9443 });
  return server;
}
