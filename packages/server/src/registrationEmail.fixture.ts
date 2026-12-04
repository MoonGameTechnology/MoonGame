import type { FastifyInstance } from 'fastify';
import { solveChallenge } from 'altcha-lib/v1';
import type { Mailer } from './authApi';

export function registrationInbox() {
  const messages = new Map<string, string>();
  const send: Mailer = ({ to, text }) => { messages.set(to, text.slice(0, 6)); return Promise.resolve(); };
  const confirmation = async (server: FastifyInstance, email: string) => {
    const puzzle = (await server.inject({ method: 'GET', url: '/auth/registration/captcha' })).json();
    const solution = await solveChallenge(puzzle.challenge, puzzle.salt, 'SHA-256', puzzle.maxnumber).promise;
    if (!solution) throw new Error('Registration challenge failed');
    const sent = await server.inject({ method: 'POST', url: '/auth/registration/code', payload: { email, challenge: puzzle.challenge, number: solution.number } });
    if (sent.statusCode !== 200) throw new Error(`Fixture could not send registration code: ${sent.statusCode}`);
    const emailCode = messages.get(email.toLowerCase());
    if (!emailCode) throw new Error('Fixture received no email code');
    return { email, emailTicket: sent.json<{ ticket: string }>().ticket, emailCode };
  };
  return { send, confirmation };
}
