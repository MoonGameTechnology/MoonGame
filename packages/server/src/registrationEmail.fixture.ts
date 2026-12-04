import type { FastifyInstance } from 'fastify';
import type { RegistrationMailer } from './registrationEmail';

export function registrationInbox() {
  const messages = new Map<string, string>();
  const send: RegistrationMailer = ({ to, code }) => { messages.set(to, code); return Promise.resolve(); };
  const confirmation = async (server: FastifyInstance, email: string) => {
    const sent = await server.inject({ method: 'POST', url: '/auth/register/email', payload: { email } });
    if (sent.statusCode !== 200) throw new Error(`Fixture could not send registration code: ${sent.statusCode}`);
    const emailCode = messages.get(email.toLowerCase());
    if (!emailCode) throw new Error('Fixture received no email code');
    return { email, emailChallenge: sent.json<{ challenge: string }>().challenge, emailCode };
  };
  return { send, confirmation };
}
