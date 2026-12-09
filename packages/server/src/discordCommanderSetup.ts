import { createHash, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { SignJWT, jwtVerify } from 'jose';
import { blockedPublicName, closedInput, parseRecoveryEmail, PORTRAIT_COUNT, reservedStaffName, validLogin } from '@void/protocol';
import { pwFingerprint } from './authApi';
import type { DiscordOAuthDeps } from './discordOAuth';
import { hashPassword } from './password';
import { registrationReceipt } from './registrationTerms';
import { slidingWindowIpLimiter } from './rateLimit';

/** A short-lived proof of Discord identity for a first registration. An existing account
 * can only sign in through the regular OAuth callback. */
export function registerDiscordCommanderSetup(app: FastifyInstance, deps: DiscordOAuthDeps, now: () => number) {
  const key = createHash('sha256').update('discord-commander-setup\0').update(deps.stateSecret).digest();
  const audience = 'discord-commander-setup';
  const limited = slidingWindowIpLimiter({ now, max: 30, windowMs: 60_000 });
  app.post('/auth/discord/commander', { bodyLimit: 3072 }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (limited(request.ip)) return reply.code(429).send({ error: 'E_RATE_LIMIT' });
    const body = request.body;
    if (!closedInput(body, ['ticket', 'login', 'portrait', 'acceptedTerms', 'email', 'emailTicket', 'emailCode', 'ageConfirmed']) || typeof body.ticket !== 'string')
      return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    if (body.ageConfirmed !== true) return reply.code(400).send({ error: 'E_AGE_REQUIRED' });
    let subject;
    try {
      const { payload } = await jwtVerify(body.ticket, key, { algorithms: ['HS256'], audience, currentDate: new Date(now()) });
      subject = payload.sub;
    } catch { /* An expired setup must start a fresh Discord sign-in. */ }
    if (!subject || await deps.users.findByDiscordId(subject)) return reply.code(401).send({ error: 'E_DISCORD_AUTH' });
    const { login, portrait } = body;
    if (typeof login !== 'string' || !validLogin(login) || blockedPublicName(login) || reservedStaffName(login))
      return reply.code(400).send({ error: 'E_NICKNAME_BLOCKED' });
    if (typeof portrait !== 'number' || !Number.isInteger(portrait) || portrait < 1 || portrait > PORTRAIT_COUNT)
      return reply.code(400).send({ error: 'E_BAD_REQUEST' });
    const receipt = registrationReceipt(body.acceptedTerms, now());
    if (receipt === false) return reply.code(400).send({ error: 'E_TERMS_VERSION' });
    const email = parseRecoveryEmail(body.email);
    if (await deps.users.findUser(login)) return reply.code(409).send({ error: 'E_LOGIN_TAKEN' });
    if (deps.verifyRegistration && !deps.verifyRegistration(email, body.emailTicket, body.emailCode))
      return reply.code(403).send({ error: 'E_REGISTRATION_CODE' });
    const hash = await hashPassword(randomBytes(32).toString('hex'));
    const created = await deps.users.createUser(login, hash, deps.verifyRegistration ? email ?? undefined : undefined, receipt, { discordId: subject, portrait });
    if (!created.ok) return reply.code(409).send({ error: created.code });
    await deps.onRegistered?.(created.userId, login).catch(() => undefined);
    const token = await deps.signSession(created.userId, login, pwFingerprint(hash));
    return reply.code(201).send({ login, token });
  });
  return (subject: string) => new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(subject)
    .setAudience(audience).setExpirationTime(Math.floor(now() / 1000) + 900).sign(key);
}
