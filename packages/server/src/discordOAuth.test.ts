import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { registerDiscordOAuth, discordLoginCandidate, discordOAuthFromEnv } from './discordOAuth';
import type { DiscordOAuthDeps } from './discordOAuth';
import { MemoryProfileStore } from './profileStore';
import { MemoryUserStore } from './store/memory/accounts';

const CLIENT = 'https://play.test';
const ENV_CFG = {
  clientId: '111',
  clientSecret: 'secret',
  redirectUri: 'https://play.test/auth/discord/callback',
};

interface DiscordCall {
  url: string;
  init?: RequestInit;
}

function host(overrides: Partial<DiscordOAuthDeps> = {}) {
  const profiles = new MemoryProfileStore();
  const users = new MemoryUserStore(profiles);
  const calls: DiscordCall[] = [];
  const registered: Array<{ accountId: string; login: string }> = [];
  const profile = { id: '424242424242424242', username: 'nebula', global_name: 'Nebula Fox' };
  const fetchFn: typeof fetch = async (url, init) => {
    const u = String(url);
    calls.push({ url: u, init });
    if (u.includes('/oauth2/token')) {
      return new Response(JSON.stringify({ access_token: 'at-1' }), { status: 200 });
    }
    if (u.includes('/users/@me')) {
      expect(init?.headers).toMatchObject({ authorization: 'Bearer at-1' });
      return new Response(JSON.stringify(profile), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  const app = Fastify();
  registerDiscordOAuth(app, {
    users,
    signSession: async (accountId) => `sess-${accountId}`,
    onRegistered: async (accountId, login) => {
      registered.push({ accountId, login });
    },
    clientOrigin: CLIENT,
    stateSecret: 'test-state-secret',
    fetchFn,
    ...ENV_CFG,
    ...overrides,
  });
  return { app, users, calls, registered, profile, profiles };
}

async function start(app: ReturnType<typeof Fastify>): Promise<string> {
  const res = await app.inject({ method: 'GET', url: '/auth/discord' });
  expect(res.statusCode).toBe(302);
  const target = new URL(res.headers.location!);
  expect(target.origin + target.pathname).toBe('https://discord.com/oauth2/authorize');
  expect(target.searchParams.get('client_id')).toBe('111');
  expect(target.searchParams.get('redirect_uri')).toBe(ENV_CFG.redirectUri);
  expect(target.searchParams.get('response_type')).toBe('code');
  expect(target.searchParams.get('scope')).toBe('identify');
  return target.searchParams.get('state')!;
}

describe('Discord OAuth — начало flow', () => {
  it('ведёт на discord.com с identify и подписанным state', async () => {
    const { app } = host();
    const state = await start(app);
    expect(state.split('.')).toHaveLength(2);
    expect(state.length).toBeGreaterThan(40);
  });
});

describe('Discord OAuth — callback', () => {
  it('отказ игрока на экране Discord — возврат с denied, без обращений к API', async () => {
    const { app, calls } = host();
    const res = await app.inject({ method: 'GET', url: '/auth/discord/callback?error=access_denied' });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe(`${CLIENT}/#discord=denied`);
    expect(calls).toHaveLength(0);
  });

  it('чужой/просроченный state отклоняется ДО обмена кода', async () => {
    const { app, calls } = host();
    for (const q of ['', '?state=broken', '?code=c&state=a.b.c']) {
      const res = await app.inject({ method: 'GET', url: `/auth/discord/callback${q}` });
      expect(res.headers.location).toBe(`${CLIENT}/#discord=error`);
    }
    expect(calls).toHaveLength(0);
  });

  it('новый игрок: аккаунт по discord id, грант новичка, сессия фрагментом', async () => {
    const { app, users, registered } = host();
    const state = await start(app);
    const res = await app.inject({ method: 'GET', url: `/auth/discord/callback?code=c1&state=${encodeURIComponent(state)}` });
    expect(res.statusCode).toBe(302);
    const target = new URL(res.headers.location!.replace('#', '?'));
    expect(res.headers.location!.startsWith(`${CLIENT}/#session=sess-`)).toBe(true);
    expect(target.searchParams.get('login')).toBe('Nebula-Fox');
    expect(target.searchParams.get('via')).toBe('discord');
    expect(registered).toHaveLength(1);
    const user = await users.findByDiscordId('424242424242424242');
    expect(user?.login).toBe('Nebula-Fox');
    // Токен — только во fragment, не в query: access-логи прокси его не видят.
    expect(res.headers.location).not.toContain('?session=');
  });

  it('повторный вход тем же Discord — существующий аккаунт, без новой регистрации', async () => {
    const { app, users, registered } = host();
    for (let i = 0; i < 2; i++) {
      const state = await start(app);
      await app.inject({ method: 'GET', url: `/auth/discord/callback?code=c${i}&state=${encodeURIComponent(state)}` });
    }
    expect(registered).toHaveLength(1);
    // Поиск логина регистронезависим — повторный вход попал в ТОТ ЖЕ аккаунт.
    expect(await users.findUser('nebula-fox')).toMatchObject({ login: 'Nebula-Fox' });
  });

  it('занятый логин получает числовой суффикс', async () => {
    const { app, users } = host();
    const taken = await users.createUser('Nebula-Fox', 'scrypt$fake');
    expect(taken.ok).toBe(true);
    const state = await start(app);
    await app.inject({ method: 'GET', url: `/auth/discord/callback?code=c&state=${encodeURIComponent(state)}` });
    expect(await users.findByDiscordId('424242424242424242')).toMatchObject({ login: 'Nebula-Fox-2' });
  });

  it('сбой обмена кода — единый нейтральный исход, без деталей', async () => {
    const failing: typeof fetch = async () => new Response('nope', { status: 400 });
    const { app } = host({ fetchFn: failing });
    const state = await start(app);
    const res = await app.inject({ method: 'GET', url: `/auth/discord/callback?code=c&state=${encodeURIComponent(state)}` });
    expect(res.headers.location).toBe(`${CLIENT}/#discord=error`);
  });
});

describe('Discord OAuth — вывод логина', () => {
  it('чистит ник до правил LOGIN_RE', () => {
    expect(discordLoginCandidate({ id: '424242424242424242', username: 'nebula.fox', global_name: 'Nebula Fox 🦊' })).toBe('Nebula-Fox');
    expect(discordLoginCandidate({ id: '424242424242424242', username: 'ab', global_name: null })).toBe('cmdr-424242');
    expect(discordLoginCandidate({ id: '424242424242424242', username: 'a'.repeat(40), global_name: null })).toHaveLength(24);
  });
});

describe('Discord OAuth — конфиг env', () => {
  it('без полного набора env flow выключен', () => {
    expect(discordOAuthFromEnv({})).toBeNull();
    expect(discordOAuthFromEnv({ DISCORD_CLIENT_ID: '1', DISCORD_CLIENT_SECRET: 's' })).toBeNull();
    expect(
      discordOAuthFromEnv({ ...ENV_CFG, DISCORD_CLIENT_ID: '1', DISCORD_CLIENT_SECRET: 's', DISCORD_REDIRECT_URI: 'http://x/auth/discord/callback' }),
    ).toBeNull();
    expect(
      discordOAuthFromEnv({ DISCORD_CLIENT_ID: '1', DISCORD_CLIENT_SECRET: 's', DISCORD_REDIRECT_URI: ENV_CFG.redirectUri }),
    ).toEqual({ clientId: '1', clientSecret: 's', redirectUri: ENV_CFG.redirectUri });
  });
});

it('returns the Discord authorization to the initiating Android package and checks its verifier before exchange', async () => {
  const { app, calls } = host();
  const verifier = 'ab'.repeat(32);
  const challenge = createHash('sha256').update(verifier).digest('hex');
  const begin = await app.inject('/auth/discord?app=com.voiddominion.player&challenge=' + challenge);
  const state = new URL(begin.headers.location!).searchParams.get('state')!;
  const landing = await app.inject('/auth/discord/callback?code=c1&state=' + state);
  expect(landing.statusCode).toBe(200);
  expect(landing.body).toContain('package=com.voiddominion.player');
  expect(calls).toHaveLength(0);
  const redeem = (v: string) => app.inject({ method:'POST', url:'/auth/discord/mobile', payload:{code:'c1',state,verifier:v} });
  expect((await redeem('00'.repeat(32))).statusCode).toBe(400);
  expect(calls).toHaveLength(0);
  const result = await redeem(verifier);
  expect(result.statusCode).toBe(200);
  expect(result.json().login).toBe('Nebula-Fox');
});

it.each(['web', 'android'])('первый вход %s сохраняет выбранные имя и портрет до выдачи сессии', async (platform) => {
  const { app, users, profiles, registered, profile } = host();
  const verifier = 'cd'.repeat(32);
  const challenge = createHash('sha256').update(verifier).digest('hex');
  const begin = await app.inject(platform === 'web' ? '/auth/discord?setup=1' :
    '/auth/discord?app=com.voiddominion.player&challenge=' + challenge);
  const state = new URL(begin.headers.location!).searchParams.get('state')!;
  const callback = () => platform === 'web' ? app.inject('/auth/discord/callback?code=c1&state=' + state) :
    app.inject({ method:'POST', url:'/auth/discord/mobile', payload:{ code:'c1', state, verifier, setup:true } });
  const result = await callback();
  const proposed = platform === 'web' ? Object.fromEntries(new URLSearchParams(new URL(result.headers.location!).hash.slice(1))) : result.json();
  expect(proposed.login).toBe('Nebula-Fox');
  expect(await users.findByDiscordId(profile.id)).toBeNull();
  const ticket = proposed.ticket ?? proposed.commander;
  const finish = (login: string) => app.inject({ method:'POST', url:'/auth/discord/commander', payload:{ ticket, login, portrait:9 } });
  await users.createUser('Taken', 'fake');
  expect((await finish('Taken')).statusCode).toBe(409);
  expect((await finish('Aurora')).statusCode).toBe(201);
  expect(registered).toHaveLength(1);
  expect(await profiles.appearance(registered[0]!.accountId)).toMatchObject({ portrait:9 });
  expect((await finish('Aurora2')).statusCode).toBe(401);
  const again = await callback();
  if (platform === 'web') expect(again.headers.location).toContain('#session=');
  else expect(again.json().token).toBeTruthy();
});

it('requires email proof even when a new Discord player opens the legacy sign-in URL', async () => {
  const { app, users, profile } = host({
    verifyRegistration: (email, ticket, code) => email === 'player@example.org' && ticket === 'issued' && code === '123456',
  });
  const state = await start(app);
  const callback = await app.inject('/auth/discord/callback?code=c1&state=' + state);
  const ticket = new URLSearchParams(new URL(callback.headers.location!).hash.slice(1)).get('commander');
  expect(ticket).toBeTruthy();
  const finish = (emailCode: string) => app.inject({ method: 'POST', url: '/auth/discord/commander',
    payload: { ticket, login: 'Aurora', portrait: 9, email: 'player@example.org', emailTicket: 'issued', emailCode } });
  expect((await finish('000000')).statusCode).toBe(403);
  expect(await users.findByDiscordId(profile.id)).toBeNull();
  expect((await finish('123456')).statusCode).toBe(201);
});
