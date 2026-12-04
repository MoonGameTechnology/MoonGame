import { solveChallenge } from 'altcha-lib/v1';

/** The challenge and its solution are exchanged only with the chosen game server. */
export async function requestRegistrationCode(base: string, email: string): Promise<string> {
  const challenge = await fetch(base + '/auth/registration/captcha', { cache: 'no-store' });
  if (!challenge.ok) throw new Error(challenge.status === 429 ? 'acc.rate-limited' : 'registration.unavailable');
  const puzzle = await challenge.json();
  if (typeof puzzle.challenge !== 'string' || typeof puzzle.salt !== 'string' ||
      !Number.isInteger(puzzle.maxnumber) || puzzle.maxnumber < 1 || puzzle.maxnumber > 50000)
    throw new Error('registration.unavailable');
  const solution = await solveChallenge(puzzle.challenge, puzzle.salt, 'SHA-256', puzzle.maxnumber).promise;
  if (!solution) throw new Error('registration.unavailable');
  const sent = await fetch(base + '/auth/registration/code', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, challenge: puzzle.challenge, number: solution.number }),
  });
  if (!sent.ok) throw new Error(sent.status === 429 ? 'acc.rate-limited' : 'registration.unavailable');
  const { ticket } = await sent.json();
  if (typeof ticket !== 'string' || !ticket) throw new Error('registration.unavailable');
  return ticket;
}
