import Fastify from 'fastify';
import { expect, it, vi } from 'vitest';
import { registerMatchApi } from './matchApi';
import { registerPressMatches } from './pressMatches';
import { createDevMatch, loadShippedData } from './scenario';

it('requires the organizer grant independently of premium and the press role', async () => {
  const app = Fastify();
  const createMatch = vi.fn(async () => ({ matchId: 'cup', seats: [] }));
  registerMatchApi(app, {
    identify: async (req) => ({
      accountId: String(req.headers.user),
      login: 'Moksim',
      press: true,
    }),
    join: async () => ({ error: 'E_NO_MATCH' }),
    pressEnabled: true,
    canCreate: (who) => who.accountId === 'organizer',
    createMatch,
    privateRooms: { entitled: async () => true, reserve: async () => 'private-cup' } as never,
    settings: { goldActions: true, startingStock: true },
  });
  try {
    const cap = async (user: string) =>
      (await app.inject({ url: '/matches/capabilities', headers: { user } })).json();
    expect((await cap('organizer')).settings.allowPress).toBe(true);
    expect((await cap('member')).settings.allowPress).toBeUndefined();
    const create = (user: string, payload: object) =>
      app.inject({ method: 'POST', url: '/matches', headers: { user }, payload });
    expect((await cap('organizer')).settings.startingStock).toBe(true);
    expect((await cap('member')).settings.startingStock).toBe(true);
    expect((await create('member', { startingStock: 5 })).statusCode).toBe(403);
    expect((await create('member', { roomPassword: 'test1234', startingStock: 7 })).statusCode).toBe(400);
    expect(createMatch).not.toHaveBeenCalled();
    expect((await create('member', { roomPassword: 'test1234', startingStock: 5 })).statusCode).toBe(200);
    expect(createMatch).toHaveBeenLastCalledWith({ reservedId: 'private-cup', goldActions: false, startingStock: 5 });
    expect((await create('organizer', { startingStock: 10 })).statusCode).toBe(200);
    expect(createMatch).toHaveBeenLastCalledWith({ startingStock: 10 });
    expect(
      (await create('member', { roomPassword: 'test1234', allowPress: true })).statusCode,
    ).toBe(403);
    expect((await cap('organizer')).settings.preparation).toBe(true);
    expect((await cap('member')).settings.preparation).toBeUndefined();
    expect((await create('member', { roomPassword: 'test1234', preparationMinutes: 10 })).statusCode).toBe(403);
    for (const preparationMinutes of [-1, 0.5, '5', null, 1e15])
      expect((await create('organizer', { preparationMinutes })).statusCode).toBe(400);
    expect((await create('organizer', { preparationMinutes: 0 })).statusCode).toBe(200);
    expect(createMatch).toHaveBeenLastCalledWith();
    expect((await create('organizer', { preparationMinutes: 10 })).statusCode).toBe(200);
    expect(createMatch).toHaveBeenLastCalledWith({ preparationMinutes: 10 });
    expect((await create('organizer', { allowPress: 'yes' })).statusCode).toBe(400);
    expect((await create('organizer', { allowPress: true })).statusCode).toBe(200);
    expect(createMatch).toHaveBeenLastCalledWith({ allowPress: true });
    expect((await create('organizer', {})).statusCode).toBe(200);
    expect(createMatch).toHaveBeenLastCalledWith();
  } finally {
    await app.close();
  }
});

it('checks the live session, press role and match opt-in before reading any room', async () => {
  const app = Fastify();
  const room = createDevMatch(loadShippedData(), { id: 'cup', time: 1000 });
  const resolve = vi.fn(async () => room);
  registerPressMatches(app, {
    identify: async (req) =>
      req.headers.user
        ? { accountId: 'v', login: 'Viewer', press: req.headers.user === 'press' }
        : null,
    listings: async (id) => (!id || id === 'cup' ? [{ matchId: 'cup', name: 'Final' }] : []),
    resolve,
    names: async () => new Map(),
  });
  try {
    const read = (url: string, user?: string) => app.inject({ url, headers: user ? { user } : {} });
    expect((await read('/matches/press')).statusCode).toBe(401);
    expect((await read('/matches/press/cup', 'player')).statusCode).toBe(403);
    expect((await read('/matches/press/closed', 'press')).statusCode).toBe(404);
    expect(resolve).not.toHaveBeenCalled();
    expect((await read('/matches/press', 'press')).json().matches).toEqual([
      { matchId: 'cup', name: 'Final' },
    ]);
    const peers = room.peerCount;
    const frame = (await read('/matches/press/cup?map=1', 'press')).json();
    expect(frame.map.nodes.length).toBeGreaterThan(0);
    expect(Object.keys(frame.players[0]).sort()).toEqual(['id', 'name', 'score']);
    expect(frame).not.toHaveProperty('token');
    expect(JSON.stringify(frame)).not.toMatch(
      /accountId|resources|passHash|sessionNonce|spyMissions/,
    );
    expect((await read('/matches/press/cup', 'press')).json()).not.toHaveProperty('map');
    expect(room.peerCount).toBe(peers);
  } finally {
    await app.close();
  }
});
