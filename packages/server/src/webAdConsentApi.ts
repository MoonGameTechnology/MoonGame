import type { FastifyInstance } from 'fastify';
import { closedInput, WEB_AD_CONSENT_REVISION } from '@void/protocol';
import type { SessionTokenResult } from './auth';
import type { UserRecord, UserStore } from './store';

export function registerWebAdConsent(
  app: FastifyInstance,
  users: UserStore,
  verify: (token: string) => Promise<SessionTokenResult>,
  fingerprint: (account: UserRecord) => string,
  now: () => number,
): void {
  app.route({
    method: ['GET', 'POST'],
    url: '/auth/web-ad-consent',
    bodyLimit: 256,
    handler: async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!users.webAdConsent || !users.setWebAdConsent) return reply.code(503).send({ error: 'E_UNAVAILABLE' });
      const write = request.method === 'POST';
      if (write && request.headers.origin !== 'https://playaverion.com')
        return reply.code(403).send({ error: 'E_FORBIDDEN' });
      const header = request.headers.authorization;
      const verified = header?.startsWith('Bearer ') ? await verify(header.slice(7).trim()) : null;
      const account = verified?.ok ? await users.findById(verified.claim.accountId) : null;
      if (!account || !verified?.ok || verified.claim.pwfp !== fingerprint(account))
        return reply.code(401).send({ error: 'E_AUTH' });
      if (!write) {
        const consent = await users.webAdConsent(account.userId);
        return { granted: consent?.revision === WEB_AD_CONSENT_REVISION && consent.granted === true };
      }
      if (!closedInput(request.body, ['revision', 'granted']) ||
          request.body.revision !== WEB_AD_CONSENT_REVISION || typeof request.body.granted !== 'boolean')
        return reply.code(400).send({ error: 'E_BAD_REQUEST' });
      const { granted } = request.body;
      if (!await users.setWebAdConsent(account, { revision: WEB_AD_CONSENT_REVISION, granted, changedAt: new Date(now()).toISOString() }))
        return reply.code(409).send({ error: 'E_SESSION_CHANGED' });
      return { granted };
    },
  });
}
