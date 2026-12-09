import { registrationInbox } from './registrationEmail.fixture';
import { createHash, randomBytes } from 'node:crypto';
import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import edition from '../../protocol/src/registrationTerms.json';
import { registerAuthApi, sessionFingerprint } from './authApi';
import { MemoryUserStore } from './store';
import { registerVkLogin, vkLoginConfig, vkRegistrationVerifier } from './vkOAuth';

const config = vkLoginConfig({ AUTH_JWT_SECRET: 'vk-test-only', VK_ID_CLIENT_ID: '12345' })!;
const origin = 'https://playaverion.com';
const callback = origin + '/auth/vk/callback';
const android = 'com.playaverion.galacticwar';
const inbox = registrationInbox();
const user = { ageConfirmed: true, login: 'OrbitPilot', password: 'a quiet orbit password', acceptedTerms: edition.sha256 };
const app = () => Fastify();
let server: ReturnType<typeof app>;
afterEach(async () => { vi.restoreAllMocks(); await server?.close(); });

function setup() {
  server = app();
  const users = new MemoryUserStore();
  const provider = vi.fn<typeof fetch>(async (_url, init) => {
    const params = init?.body as URLSearchParams;
    return Response.json({ state: params.get('state'), user_id: 314, access_token: 'provider-only' });
  });
  const sign = vi.fn(async (_id: string, _name: string, _fp?: string) => 'game-session');
  registerVkLogin(server, config, users, sign, provider);
  registerAuthApi(server, { users, verifyVkRegistration: vkRegistrationVerifier(config),
    signSession: sign, registrationMail: inbox.send, scryptParams: { N: 4096, r: 8, p: 1 } });
  return { provider, users, sign };
}
const post = (url: string, payload: object) => server.inject({ method: 'POST', url, payload });
async function begin(mobile?: string) {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const response = await post('/auth/vk/begin', { challenge, app: mobile });
  expect(response.statusCode).toBe(200);
  const { url, state } = response.json();
  return { url: new URL(url), challenge, payload: { verifier, state, code: 'code', device_id: 'device' } };
}
const exchange = (payload: object) => post('/auth/vk/exchange', payload);

describe('VK ID', () => {
  it('requires a configured public client and game accounts', () => {
    expect(vkLoginConfig({})).toBeNull();
    expect(vkLoginConfig({ VK_ID_CLIENT_ID: '123' })).toBeNull();
    expect(vkLoginConfig({ VK_ID_CLIENT_ID: 'bad', AUTH_JWT_SECRET: 'test' })).toBeNull();
  });
  it('opens game registration once, requires terms and returns the same game identity on next login', async () => {
    const { provider, users, sign } = setup();
    await users.createUser('DiscordPilot', 'other-hash', undefined, undefined, { discordId: '314' });
    const { url, challenge, payload } = await begin();
    expect(url.origin + url.pathname).toBe('https://id.vk.ru/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({ response_type: 'code', client_id: '12345',
      redirect_uri: callback, code_challenge_method: 'S256', code_challenge: challenge,
      state: payload.state, scope: 'vkid.personal_info' });
    const ret = await server.inject({ method: 'GET', url: '/auth/vk/callback', query: {
      code: payload.code, device_id: payload.device_id, state: payload.state } });
    expect(ret.statusCode).toBe(302);
    expect(ret.headers.location).toBe(origin + '/#vk=return&state=' + payload.state + '&code=code&device_id=device');
    const redeemed = await exchange(payload);
    expect(Object.keys(redeemed.json())).toEqual(['ticket']);
    const { ticket } = redeemed.json();
    expect(provider.mock.calls[0]?.[0]).toBe('https://id.vk.ru/oauth2/auth');
    expect(Object.fromEntries(provider.mock.calls[0]?.[1]?.body as URLSearchParams)).toEqual({
      state: payload.state, device_id: 'device', code: 'code', code_verifier: payload.verifier,
      client_id: '12345', grant_type: 'authorization_code', redirect_uri: callback });
    expect((await exchange(payload)).statusCode).toBe(400);
    expect(await users.findByVkId('314')).toBeNull();
    expect((await post('/auth/register', { ...user, acceptedTerms: undefined, vkTicket: ticket })).statusCode).toBeGreaterThanOrEqual(400);
    expect((await post('/auth/register', { ...user, vkTicket: 'invalid' })).statusCode).toBe(401);
    expect((await post('/auth/register', { ...user, vkTicket: ticket })).statusCode).toBe(403);
    const registration = { ...user, vkTicket: ticket, ...await inbox.confirmation(server, 'vk@example.test') };
    for (const ageConfirmed of [undefined, false, 'true', 1]) {
      const refused = await post('/auth/register', { ...registration, ageConfirmed });
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toEqual({ error: 'E_AGE_REQUIRED' });
      expect(await users.findByVkId('314')).toBeNull();
    }
    expect((await post('/auth/register', registration)).statusCode).toBe(201);
    const record = (await users.findByVkId('314'))!;
    expect(record.login).toBe(user.login);
    expect(record.termsAcceptance?.sha256).toBe(edition.sha256);
    expect((await post('/auth/register', { ...user, login: 'AnotherPilot', vkTicket: ticket, ...await inbox.confirmation(server, 'other-vk@example.test') })).statusCode).toBe(409);
    expect((await exchange((await begin(android)).payload)).json()).toEqual({ login: user.login, token: 'game-session' });
    expect(sign).toHaveBeenLastCalledWith(record.userId, user.login, sessionFingerprint(record));
    // Two full registrations (refused without the age confirmation, then accepted) take
    // ~2.5 s alone and pass 5 s under the full gate's load.
  }, 20_000);
  it('delivers the return only to the requesting RuStore package and handles cancellation', async () => {
    const { provider } = setup();
    const { challenge, payload } = await begin(android);
    const get = (query: Record<string, string>) => server.inject({ method: 'GET', url: '/auth/vk/callback', query });
    expect((await get({ state: 'unknown', code: 'hi' })).statusCode).toBe(400);
    const denied = await get({ state: payload.state, error: 'access_denied' });
    expect(denied.body).toContain('error=denied#Intent;scheme=averion;package=' + android);
    const another = await begin();
    const outage = await get({ state: another.payload.state, error: 'temporarily_unavailable' });
    expect(outage.headers.location).toBe(origin + '/#vk=return&state=' + another.payload.state + '&error=unavailable');
    expect((await exchange(another.payload)).statusCode).toBe(400);
    expect(denied.headers['cache-control']).toBe('no-store');
    expect((await exchange(payload)).statusCode).toBe(400);
    expect(denied.headers['referrer-policy']).toBe('no-referrer');
    expect((await post('/auth/vk/begin', { challenge, app: 'unknown.app' })).statusCode).toBe(400);
    expect(provider).not.toHaveBeenCalled();
  });
  it('requires the initiating verifier and a matching response from VK', async () => {
    const { provider } = setup();
    const { payload } = await begin();
    expect((await exchange({ ...payload, verifier: randomBytes(32).toString('base64url') })).statusCode).toBe(400);
    expect(provider).not.toHaveBeenCalled();
    provider.mockResolvedValueOnce(Response.json({ state: 'different', user_id: 314, access_token: 'provider-only' }));
    expect((await exchange(payload)).statusCode).toBe(401);
    expect((await exchange(payload)).statusCode).toBe(400);
    provider.mockRejectedValueOnce(Error('offline'));
    expect((await exchange((await begin()).payload)).json()).toEqual({ error: 'E_VK_AUTH' });
    const fresh = await begin();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 600_001);
    expect((await exchange(fresh.payload)).statusCode).toBe(400);
  });
});
