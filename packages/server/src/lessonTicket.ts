/**
 * Lesson tickets: the server stamps the start of a training lesson, and a lesson reward is
 * paid only against that stamp and only after the lesson could really have been played
 * (owner's resolution 2026-12-09, audit item 5 «simple protection»).
 *
 * The ticket is stateless: `issuedAt` plus an HMAC over the account, the lesson and
 * `issuedAt`. It cannot be moved to another account or lesson, and its age is the time
 * the lesson took. A replayed ticket pays nothing new: the reward itself is once per
 * (account, lesson). A lesson finished without a ticket (offline, an older client) is not
 * paid; replaying it online is.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** The shortest a lesson can be played in; a claim before that is retried later. */
export const LESSON_MIN_MS = 60_000;
const TICKET = /^(\d{13})\.([A-Za-z0-9_-]{43})$/;

export type LessonTicketCheck = 'ok' | 'E_LESSON_TICKET' | 'E_LESSON_TOO_SOON';

export interface LessonTickets {
  issue(accountId: string, lesson: string, now: number): string;
  check(accountId: string, lesson: string, ticket: unknown, now: number): LessonTicketCheck;
}

/** `secret` is the host's `AUTH_JWT_SECRET`; without it the key lives only in this process. */
export function lessonTickets(secret?: string): LessonTickets {
  const key = secret
    ? createHash('sha256').update(secret).update('\0lesson-ticket').digest()
    : randomBytes(32);
  const mac = (accountId: string, lesson: string, at: string) =>
    createHmac('sha256', key).update(`${accountId}\0${lesson}\0${at}`).digest();
  return {
    issue(accountId, lesson, now) {
      const at = String(Math.floor(now)).padStart(13, '0');
      return `${at}.${mac(accountId, lesson, at).toString('base64url')}`;
    },
    check(accountId, lesson, ticket, now) {
      const match = typeof ticket === 'string' ? TICKET.exec(ticket) : null;
      if (!match) return 'E_LESSON_TICKET';
      const at = match[1]!;
      const given = Buffer.from(match[2]!, 'base64url');
      const expected = mac(accountId, lesson, at);
      if (given.length !== expected.length || !timingSafeEqual(given, expected))
        return 'E_LESSON_TICKET';
      const age = now - Number(at);
      if (age < 0) return 'E_LESSON_TICKET';
      return age < LESSON_MIN_MS ? 'E_LESSON_TOO_SOON' : 'ok';
    },
  };
}
