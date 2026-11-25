import Fastify from 'fastify';
import { describe, it, expect, vi } from 'vitest';
import { registerPlayerReports } from './playerReportApi';
import { MemoryMatchChat } from './matchChatStore';
import type { ChatEntry } from './matchChatStore';
import type { MatchRoom } from './matchRoom';
import { randomUUID } from 'node:crypto';
describe('player reporting', () => {
  it('binds reporter and target to the authenticated match and only attaches the server’s visible original', async () => {
    const app = Fastify(),
      send = vi.fn(async () => ({ status: 200, data: { id: 'case' } }));
    const room = {
      reportEvidence: vi.fn(async (...args: string[]) =>
        args.at(-1) === 'seen' ? { id: 'seen', text: 'original', channel: 'dm', at: 1 } : null,
      ),
    };
    registerPlayerReports(app, {
      identify: async (req) =>
        req.headers.authorization ? { accountId: 'a', login: 'Alpha' } : null,
      seats: {
        seatedNicks: async (id) =>
          id === 'm'
            ? [
                { playerId: 'p1', nick: 'Alpha' },
                { playerId: 'p2', nick: 'Beta' },
              ]
            : [],
      },
      users: { findUser: async () => ({ userId: 'b', login: 'Beta', passHash: 'test' }) },
      room: () => room as unknown as MatchRoom,
      intake: send,
    });
    const input = {
      seat: 'p2',
      nick: 'Beta',
      request: randomUUID(),
      reason: 'abuse',
      detail: '',
      messageId: 'seen',
      reporter: 'impersonated',
      evidence: 'invented',
    };
    const post = (id: string, payload: object, auth = true) =>
      app.inject({
        method: 'POST',
        url: '/matches/' + id + '/reports',
        payload,
        headers: auth ? { authorization: 'Bearer test' } : {},
      });
    try {
      expect((await post('m', input, false)).statusCode).toBe(401);
      expect((await post('other', input)).statusCode).toBe(403);
      expect((await post('m', { ...input, nick: 'old' })).statusCode).toBe(403);
      expect((await post('m', { ...input, seat: 'p1', nick: 'Alpha' })).statusCode).toBe(403);
      expect((await post('m', { ...input, messageId: 'private' })).statusCode).toBe(400);
      expect(send).not.toHaveBeenCalled();
      expect((await post('m', input)).statusCode).toBe(200);
      expect(send).toHaveBeenCalledWith(
        '/submit',
        expect.objectContaining({
          reporter: 'a',
          target: 'b',
          evidence: { id: 'seen', text: 'original', channel: 'dm', at: 1 },
        }),
      );
    } finally {
      await app.close();
    }
  });
  it('keeps personal decisions readable when intake is offline and flags each unavailable source independently', async () => {
    const app = Fastify();
    const decision = {
      id: 'case',
      target: 'a',
      measure: 'mute1h' as const,
      reason: 'abuse',
      at: 100,
    };
    const own = vi.fn(async () => [decision]);
    let down = true;
    registerPlayerReports(app, {
      identify: async () => ({ accountId: 'a', login: 'Alpha' }),
      seats: { seatedNicks: async () => [] },
      users: { findUser: async () => null },
      room: () => null,
      measures: { own, apply: async () => {} },
      intake: async (path) => {
        if (path === '/pending') return { status: 200, data: { actions: [] } };
        if (down) throw Error('E_UNAVAILABLE');
        return { status: 200, data: { reports: [{ id: 'existing' }] } };
      },
    });
    try {
      const first = await app.inject('/me/reports');
      expect(first.statusCode).toBe(200);
      expect(first.json()).toEqual({
        reports: [],
        measures: [{ id: 'case', measure: 'mute1h', reason: 'abuse', at: 100 }],
        reportsUnavailable: true,
        measuresUnavailable: false,
      });
      expect(own).toHaveBeenCalledWith('a');
      own.mockRejectedValue(Error('offline'));
      expect((await app.inject('/me/reports')).statusCode).toBe(503);
      down = false;
      expect((await app.inject('/me/reports')).json()).toMatchObject({
        reports: [{ id: 'existing' }],
        measures: [],
        reportsUnavailable: false,
        measuresUnavailable: true,
      });
    } finally {
      await app.close();
    }
  });
  it('bounds traffic before identification and preserves a separate read budget for the reporter', async () => {
    const app = Fastify();
    const identify = vi.fn(async () => ({ accountId: 'a', login: 'Alpha' }));
    registerPlayerReports(app, {
      identify,
      seats: { seatedNicks: async () => [] },
      users: { findUser: async () => null },
      room: () => null,
      intake: async () => ({ status: 200, data: { reports: [] } }),
    });
    try {
      const write = () => app.inject({ method: 'POST', url: '/matches/m/reports', payload: {} });
      for (let i = 0; i < 30; i++) expect((await write()).statusCode).toBe(400);
      expect((await write()).statusCode).toBe(429);
      expect((await app.inject('/me/reports')).statusCode).toBe(200);
      for (let i = 32; i < 120; i++) await write();
      expect(identify).toHaveBeenCalledTimes(120);
      const blocked = await app.inject('/me/reports');
      expect(blocked.statusCode).toBe(429);
      expect(blocked.headers['retry-after']).toBe('60');
      expect(identify).toHaveBeenCalledTimes(120);
      expect(
        (await app.inject({ url: '/me/reports', remoteAddress: '192.0.2.1' })).statusCode,
      ).toBe(200);
    } finally {
      await app.close();
    }
  });
  it('only mutes the target and expires by wall clock', async () => {
    const chat = new MemoryMatchChat(),
      m: ChatEntry = {
        message: { id: 'x', channel: 'dm', from: 'a', to: 'b', text: 'ok', at: 0 },
        sender: 'a',
        target: 'b',
        audience: [],
      };
    await chat.measures.apply({
      id: 'case',
      target: 'abc',
      measure: 'mute1h',
      at: Date.now(),
      reason: 'abuse',
    });
    expect(() => chat.append('m', m, 'abc')).toThrow('E_CHAT_MUTED');
    expect(() => chat.append('m', m, 'another')).not.toThrow();
    await chat.measures.apply({
      id: 'expired',
      target: 'old',
      measure: 'mute1h',
      at: Date.now() - 3_600_001,
      reason: 'abuse',
    });
    expect(() => chat.append('m', m, 'old')).not.toThrow();
  });
});

it.skipIf(!process.env.DATABASE_URL)(
  'enforces a delivered decision on all PostgreSQL chat channels and keeps receipts across pools',
  async () => {
    const { Pool } = await import('pg');
    const { migrate, PostgresMatchStore } = await import('./store');
    const { PostgresMatchChat } = await import('./matchChatStore');
    const { createDevMatch, loadShippedData } = await import('./scenario');
    const { snapshotOf } = await import('./persistence');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL });
    const match = randomUUID(),
      target = randomUUID(),
      id = randomUUID();
    try {
      await migrate(pool);
      await new PostgresMatchStore(pool).save(
        snapshotOf(createDevMatch(loadShippedData(), { id: match })),
      );
      await pool.query('INSERT INTO users(id,login,pass_hash) VALUES($1,$2,$3)', [
        target,
        'qa-' + target,
        'test',
      ]);
      await pool.query('INSERT INTO seats(room,nick,player_id) VALUES($1,$2,$3)', [
        match,
        'qa-' + target,
        'green',
      ]);
      const store = new PostgresMatchChat(pool);
      const m = { id, target, measure: 'mute1h' as const, reason: 'abuse', at: Date.now() };
      await store.measures.apply(m);
      await store.measures.apply(m);
      for (const channel of ['dm', 'session', 'coalition'] as const) {
        const entry: ChatEntry = {
          message: { id: randomUUID(), at: 0, from: 'green', channel, text: 'test' },
          sender: 'g',
          target: null,
          audience: [],
        };
        await expect(store.append(match, entry)).rejects.toThrow('E_CHAT_MUTED');
        await expect(store.findMessage(match, entry.message.id)).resolves.toBeUndefined();
        await store.append(match, { ...entry, message: { ...entry.message, from: 'other' } });
      }
      expect(await new PostgresMatchChat(pool).measures.own(target)).toEqual([m]);
      const withdrawal = { ...m, measure: 'withdrawn' as const, at: m.at + 1 };
      await store.measures.apply(withdrawal);
      await store.measures.apply(m);
      expect(await store.measures.own(target)).toEqual([withdrawal]);
      await store.append(match, {
        message: { id: randomUUID(), at: 0, from: 'green', channel: 'session', text: 'restored' },
        sender: 'g',
        target: null,
        audience: [],
      });
      await pool.query('DELETE FROM users WHERE id=$1', [target]);
      expect(await store.measures.own(target)).toEqual([]);
    } finally {
      await pool.end();
    }
  },
);
