import { randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { closedInput, parseRecoveryEmail } from '@void/protocol';
import { slidingWindowIpLimiter } from './rateLimit';

export type RegistrationMailer = (message: { to: string; code: string; locale?: string }) => Promise<void>;
export type ConfirmRegistrationEmail = (email: string, challenge: unknown, code: unknown) => boolean;

const ttl = 10 * 60_000;
const maxChallenges = 2048;

export function registerEmailChallenge(
  app: FastifyInstance,
  sendMail: RegistrationMailer | undefined,
  now: () => number,
): ConfirmRegistrationEmail {
  const challengeById = new Map<string, { email: string; code: string; expiresAt: number; attempts: number }>();
  const limitIp = slidingWindowIpLimiter({ now, max: 20, windowMs: ttl });
  const limitAddress = slidingWindowIpLimiter({ now, max: 3, windowMs: ttl });
  let sending = 0;

  app.post('/auth/register/email', { bodyLimit: 1024 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!closedInput(request.body, ['email', 'locale'])) return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    const parsed = parseRecoveryEmail(request.body.email);
    if (!parsed) return reply.code(400).send({ error: 'E_EMAIL_REQUIRED' });
    if (!sendMail) return reply.code(503).send({ error: 'E_EMAIL_DELIVERY' });
    const email = parsed.toLowerCase();
    for (const [id, entry] of challengeById) {
      if (entry.expiresAt > now()) break;
      challengeById.delete(id);
    }
    if (sending >= 8 || challengeById.size + sending >= maxChallenges || limitIp(request.ip) || limitAddress(email))
      return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const id = randomBytes(24).toString('base64url');
    const code = String(randomInt(100_000_000)).padStart(8, '0');
    const locale = typeof request.body.locale === 'string' && request.body.locale.length <= 16
      ? request.body.locale : undefined;
    sending += 1;
    try {
      await sendMail({ to: email, code, locale });
      challengeById.set(id, { email, code, expiresAt: now() + ttl, attempts: 5 });
      return { challenge: id };
    } catch {
      return reply.code(503).send({ error: 'E_EMAIL_DELIVERY' });
    } finally {
      sending -= 1;
    }
  });

  return (email, id, code) => {
    if (typeof id !== 'string' || typeof code !== 'string' || !/^\d{8}$/.test(code)) return false;
    const entry = challengeById.get(id);
    if (!entry || entry.email !== email.toLowerCase()) return false;
    if (entry.expiresAt <= now()) {
      challengeById.delete(id);
      return false;
    }
    const matches = timingSafeEqual(Buffer.from(entry.code), Buffer.from(code));
    if (matches || --entry.attempts <= 0) challengeById.delete(id);
    return matches;
  };
}
