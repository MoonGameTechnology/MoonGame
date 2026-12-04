import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createChallenge, verifySolution } from 'altcha-lib/v1';
import type { FastifyInstance } from 'fastify';
import { closedInput, parseRecoveryEmail } from '@void/protocol';
import type { Mailer } from './authApi';

const MINUTE = 60_000;
const LIMIT = 4096;
type Puzzle = Awaited<ReturnType<typeof createChallenge>>;
interface PendingCode { id: string; code: string; attempts: number; issued: number; expires: number }

export function registrationVerification(app: FastifyInstance, mail: Mailer | null, limited: (ip: string) => boolean, now: () => number) {
  const secret = randomBytes(32).toString('hex');
  const puzzles = new Map<string, { puzzle: Puzzle; expires: number }>();
  const pending = new Map<string, PendingCode>();
  let sending = 0;
  function prune<T extends { expires: number }>(map: Map<string, T>) {
    for (const [key, row] of map) {
      if (row.expires > now()) break;
      map.delete(key);
    }
  }

  app.get('/auth/registration/captcha', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!mail) return reply.code(503).send({ error: 'E_REGISTRATION_MAIL_UNAVAILABLE' });
    prune(puzzles);
    if (limited(request.ip) || puzzles.size >= LIMIT) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const puzzle = await createChallenge({ hmacKey: secret, algorithm: 'SHA-256', maxNumber: 50000 });
    puzzles.set(puzzle.challenge, { puzzle, expires: now() + 5 * MINUTE });
    return { challenge: puzzle.challenge, salt: puzzle.salt, maxnumber: puzzle.maxnumber };
  });

  app.post('/auth/registration/code', { bodyLimit: 1024 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (!mail) return reply.code(503).send({ error: 'E_REGISTRATION_MAIL_UNAVAILABLE' });
    if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const body = request.body;
    if (!closedInput(body, ['email', 'challenge', 'number'])) return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    const email = parseRecoveryEmail(body.email)?.toLowerCase();
    const row = typeof body.challenge === 'string' ? puzzles.get(body.challenge) : undefined;
    if (!email || !row || row.expires <= now() || typeof body.number !== 'number' ||
        !Number.isInteger(body.number) || body.number < 0 || body.number > 50000)
      return reply.code(400).send({ error: 'E_REGISTRATION_CAPTCHA' });
    puzzles.delete(row.puzzle.challenge);
    if (!await verifySolution({ ...row.puzzle, number: body.number }, secret))
      return reply.code(400).send({ error: 'E_REGISTRATION_CAPTCHA' });

    prune(pending);
    const previous = pending.get(email);
    if ((previous && previous.issued + MINUTE > now()) || pending.size >= LIMIT || sending >= 8)
      return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const code = String(randomInt(1000000)).padStart(6, '0');
    const entry = { id: randomUUID(), code, attempts: 5, issued: now(), expires: now() + 10 * MINUTE };
    pending.delete(email);
    pending.set(email, entry);
    sending++;
    try {
      await mail({ to: email, subject: 'Averion · Код регистрации / Registration code', text:
        code + '\n\nКод регистрации Averion действует 10 минут.\nYour Averion registration code is valid for 10 minutes.' });
    } catch {
      if (pending.get(email) === entry) pending.delete(email);
      return reply.code(503).send({ error: 'E_REGISTRATION_MAIL_UNAVAILABLE' });
    } finally { sending--; }
    return { ticket: entry.id };
  });

  return (email: string | null | undefined, ticket: unknown, code: unknown): boolean => {
    if (!email) return false;
    const key = email.toLowerCase();
    const entry = pending.get(key);
    if (!entry || entry.expires <= now() || entry.id !== ticket) return false;
    const ok = entry.code === code;
    if (ok || --entry.attempts <= 0) pending.delete(key);
    return ok;
  };
}
