import { describe, expect, it } from 'vitest';
import { LESSON_MIN_MS, lessonTickets } from './lessonTicket';

describe('lesson tickets', () => {
  const t0 = 1_765_000_000_000;
  const tickets = lessonTickets('secret-of-this-host');

  it('pays only after the lesson could have been played', () => {
    const ticket = tickets.issue('alice', 'navigation', t0);
    expect(tickets.check('alice', 'navigation', ticket, t0)).toBe('E_LESSON_TOO_SOON');
    expect(tickets.check('alice', 'navigation', ticket, t0 + LESSON_MIN_MS - 1)).toBe('E_LESSON_TOO_SOON');
    expect(tickets.check('alice', 'navigation', ticket, t0 + LESSON_MIN_MS)).toBe('ok');
    expect(tickets.check('alice', 'navigation', ticket, t0 + 86_400_000)).toBe('ok');
  });

  it('is bound to the account, the lesson and the host key', () => {
    const ticket = tickets.issue('alice', 'navigation', t0);
    const later = t0 + LESSON_MIN_MS;
    expect(tickets.check('bob', 'navigation', ticket, later)).toBe('E_LESSON_TICKET');
    expect(tickets.check('alice', 'mining', ticket, later)).toBe('E_LESSON_TICKET');
    expect(lessonTickets('another-host').check('alice', 'navigation', ticket, later)).toBe('E_LESSON_TICKET');
    // The same secret after a restart keeps the ticket valid.
    expect(lessonTickets('secret-of-this-host').check('alice', 'navigation', ticket, later)).toBe('ok');
  });

  it('refuses an edited start, a future start and malformed input', () => {
    const ticket = tickets.issue('alice', 'navigation', t0);
    const [at, mac] = ticket.split('.') as [string, string];
    const earlier = String(Number(at) - LESSON_MIN_MS) + '.' + mac;
    expect(tickets.check('alice', 'navigation', earlier, t0)).toBe('E_LESSON_TICKET');
    expect(tickets.check('alice', 'navigation', ticket, t0 - 1)).toBe('E_LESSON_TICKET');
    for (const bad of [undefined, null, 42, '', 'x.y', at, ticket + 'A', { ticket }])
      expect(tickets.check('alice', 'navigation', bad, t0 + LESSON_MIN_MS)).toBe('E_LESSON_TICKET');
  });

  it('without a secret the key is random per process', () => {
    const a = lessonTickets();
    const ticket = a.issue('alice', 'navigation', t0);
    expect(a.check('alice', 'navigation', ticket, t0 + LESSON_MIN_MS)).toBe('ok');
    expect(lessonTickets().check('alice', 'navigation', ticket, t0 + LESSON_MIN_MS)).toBe('E_LESSON_TICKET');
  });
});
