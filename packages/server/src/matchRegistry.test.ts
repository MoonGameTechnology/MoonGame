import { describe, it, expect, beforeAll } from 'vitest';
import { MS_PER_DAY, type GameData, type MatchConfig } from '@void/shared-core';
import { MatchRegistry, nextPersonalEvent } from './matchRegistry';
import { MemoryAccountStore } from './store';
import { createDevMatch, loadShippedData } from './scenario';

let data: GameData;
beforeAll(() => {
  data = loadShippedData();
});

function room(id: string, opts: { days?: number; players?: string[]; config?: MatchConfig } = {}) {
  return createDevMatch(data, {
    id,
    players: opts.players ?? ['green', 'red'],
    time: (opts.days ?? 0) * MS_PER_DAY,
    ...(opts.config ? { config: opts.config } : {}),
  });
}

describe('MatchRegistry — match-browser read-model', () => {
  it('refuses a failed archive write without leaking storage details or changing the list', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    reg.register(room('failed-write'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    await accounts.resolveSeat('failed-write', 'alice', ['green', 'red']);
    accounts.setMatchArchived = async () => { throw new Error('private database detail'); };
    expect(await reg.archive('failed-write', 'alice')).toEqual({ ok: false, code: 'E_ARCHIVE_STORE' });
    expect((await reg.list('alice')).active.map(m => m.matchId)).toEqual(['failed-write']);
  });

  it('keeps a personal archive through reconnect, re-registration and a new registry', async () => {
    const accounts = new MemoryAccountStore();
    const meta = { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 };
    const first = new MatchRegistry(accounts);
    first.register(room('persist'), meta);
    await accounts.resolveSeat('persist', 'alice', ['green', 'red']);
    await accounts.resolveSeat('persist', 'bob', ['green', 'red']);
    expect(await first.archive('persist', 'alice')).toEqual({ ok: true });
    await accounts.resolveSeat('persist', 'alice', ['green', 'red']);
    first.register(room('persist'), meta);
    expect((await first.list('alice')).active).toHaveLength(0);
    const next = new MatchRegistry(accounts);
    next.register(room('persist'), meta);
    expect((await next.list('alice')).archived.map(m => m.matchId)).toEqual(['persist']);
    expect((await next.list('bob')).active.map(m => m.matchId)).toEqual(['persist']);
    await next.unarchive('persist', 'alice');
    expect((await first.list('alice')).active.map(m => m.matchId)).toEqual(['persist']);
  });

  it('buckets matches into available / active / archived for a viewer', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    reg.register(room('m1'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 3 });
    reg.register(room('m2'), { mapId: 'duel', rules: { timeScale: 2 }, createdAt: 2 });
    reg.register(room('m3'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    // alice is seated in m1 and m3; she has archived m3.
    await accounts.resolveSeat('m1', 'alice', ['green', 'red']);
    await accounts.resolveSeat('m3', 'alice', ['green', 'red']);
    expect(await reg.archive('m3', 'alice')).toEqual({ ok: true });

    const lists = await reg.list('alice');
    expect(lists.active.map((s) => s.matchId)).toEqual(['m1']);
    expect(lists.archived.map((s) => s.matchId)).toEqual(['m3']);
    expect(lists.available.map((s) => s.matchId)).toEqual(['m2']); // joinable, not hers
  });

  it('reports the status line: days, players X/Y, map, rules', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    const rules: MatchConfig = { timeScale: 4, victory: { scoreLimit: 500 } };
    reg.register(room('m1', { days: 5 }), { mapId: 'nexus-duel', rules, createdAt: 1 });
    await accounts.resolveSeat('m1', 'bob', ['green', 'red']); // 1 of 2 seats taken

    const sum = (await reg.list('bob')).active[0]!;
    expect(sum.days).toBe(5);
    expect(sum.players).toEqual({ seated: 1, capacity: 2 });
    expect(sum.mapId).toBe('nexus-duel');
    expect(sum.rules).toEqual(rules);
    expect(sum.status).toBe('ongoing');
  });

  it('"days running" counts elapsed game time from the match start, not since epoch', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    const start = 1_000 * MS_PER_DAY; // a match whose clock began at a large world-time
    reg.register(room('m1', { days: 1003 }), {
      mapId: 'duel',
      rules: { timeScale: 1 },
      createdAt: 1,
      startedAt: start,
    });
    const sum = (await reg.list(null)).available[0]!;
    expect(sum.days).toBe(3); // 1003 - 1000 days, not days-since-epoch
  });

  it('archive is fail-secure: unknown match and non-participants are rejected', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    reg.register(room('m1'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    expect(await reg.archive('nope', 'alice')).toEqual({ ok: false, code: 'E_NO_MATCH' });
    expect(await reg.archive('m1', 'stranger')).toEqual({ ok: false, code: 'E_FORBIDDEN' });
    expect(await reg.archive('m1', '')).toEqual({ ok: false, code: 'E_FORBIDDEN' }); // no nick
    await accounts.resolveSeat('m1', 'alice', ['green', 'red']);
    expect(await reg.archive('m1', 'alice')).toEqual({ ok: true });
  });

  it('archive is per-player: it does not hide the match from anyone else', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    reg.register(room('m1'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    await accounts.resolveSeat('m1', 'alice', ['green', 'red']);
    await accounts.resolveSeat('m1', 'bob', ['green', 'red']);
    await reg.archive('m1', 'alice');
    expect((await reg.list('alice')).archived.map((s) => s.matchId)).toEqual(['m1']);
    expect((await reg.list('alice')).active).toHaveLength(0);
    expect((await reg.list('bob')).active.map((s) => s.matchId)).toEqual(['m1']); // bob unaffected
  });

  it('unarchive restores a match to the active tab', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    reg.register(room('m1'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    await accounts.resolveSeat('m1', 'alice', ['green', 'red']);
    await reg.archive('m1', 'alice');
    expect(await reg.unarchive('m1', 'alice')).toEqual({ ok: true });
    const lists = await reg.list('alice');
    expect(lists.archived).toHaveLength(0);
    expect(lists.active.map((s) => s.matchId)).toEqual(['m1']);
  });

  it('an anonymous viewer (no nick) sees only joinable matches', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    reg.register(room('m1'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    const lists = await reg.list(null);
    expect(lists.available.map((s) => s.matchId)).toEqual(['m1']);
    expect(lists.active).toHaveLength(0);
    expect(lists.archived).toHaveLength(0);
  });

  it('omits a full match the viewer is not in (not joinable, not theirs)', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    reg.register(room('m1'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    await accounts.resolveSeat('m1', 'p1', ['green', 'red']);
    await accounts.resolveSeat('m1', 'p2', ['green', 'red']); // both seats taken
    const lists = await reg.list('outsider');
    expect(lists.available).toHaveLength(0);
    expect(lists.active).toHaveLength(0);
  });

  it('orders each tab newest-first by createdAt', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    reg.register(room('old'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    reg.register(room('new'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 9 });
    expect((await reg.list('x')).available.map((s) => s.matchId)).toEqual(['new', 'old']);
  });

  it('get / has / ids reflect the registered matches', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    const r = room('m1');
    reg.register(r, { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    expect(reg.has('m1')).toBe(true);
    expect(reg.has('nope')).toBe(false);
    expect(reg.get('m1')).toBe(r);
    expect(reg.get('nope')).toBeUndefined();
    expect(reg.ids()).toEqual(['m1']);
  });
});

describe('MatchRegistry — entry window (SES-2.3)', () => {
  const WINDOW = 4 * MS_PER_DAY; // 4 real days

  it('closes an enrolled public room at its stored wall-clock deadline while the idle simulation sleeps', () => {
    let now = 100;
    const reg = new MatchRegistry(new MemoryAccountStore(), data, () => now);
    const meta = { mapId: 'ffa-20', rules: { timeScale: 12 }, createdAt: now, entryWindowMs: 200 };
    reg.register(room('managed'), meta);
    reg.register(room('manual'), meta);
    reg.useRotationWindow('managed');
    now += 199;
    expect(reg.entryOpen('managed')).toBe(true);
    now++;
    expect(reg.entryOpen('managed')).toBe(false);
    expect(reg.entryOpen('manual')).toBe(true);
  });

  it('no entryWindowMs ⇒ always open (dev / test default)', () => {
    const reg = new MatchRegistry(new MemoryAccountStore());
    reg.register(room('m1', { days: 999 }), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    expect(reg.entryOpen('m1')).toBe(true);
  });

  it('open before the real-time window, closed at/after it (timeScale 1: game days = real days)', () => {
    const reg = new MatchRegistry(new MemoryAccountStore());
    reg.register(room('young', { days: 3 }), {
      mapId: 'duel',
      rules: { timeScale: 1 },
      createdAt: 1,
      entryWindowMs: WINDOW,
    });
    reg.register(room('old', { days: 4 }), {
      mapId: 'duel',
      rules: { timeScale: 1 },
      createdAt: 1,
      entryWindowMs: WINDOW,
    });
    expect(reg.entryOpen('young')).toBe(true); // 3 real days < 4
    expect(reg.entryOpen('old')).toBe(false); // 4 real days = window → closed
  });

  it('the window is REAL time: timeScale divides game time (×24: 96 game-days = 4 real days)', () => {
    const reg = new MatchRegistry(new MemoryAccountStore());
    // 90 game-days at ×24 = 3.75 real days → still open; 96 game-days = 4 real days → closed.
    reg.register(room('fast-young', { days: 90 }), {
      mapId: 'duel',
      rules: { timeScale: 24 },
      createdAt: 1,
      entryWindowMs: WINDOW,
    });
    reg.register(room('fast-old', { days: 96 }), {
      mapId: 'duel',
      rules: { timeScale: 24 },
      createdAt: 1,
      entryWindowMs: WINDOW,
    });
    expect(reg.entryOpen('fast-young')).toBe(true);
    expect(reg.entryOpen('fast-old')).toBe(false);
  });

  it('an unknown match is closed (fail-secure — no seat can be claimed in it)', () => {
    const reg = new MatchRegistry(new MemoryAccountStore());
    expect(reg.entryOpen('ghost')).toBe(false);
  });

  it('a closed-window match drops out of «available» even with free seats; a seated player keeps it on «active»', async () => {
    const accounts = new MemoryAccountStore();
    const reg = new MatchRegistry(accounts);
    reg.register(room('closed', { days: 10 }), {
      mapId: 'duel',
      rules: { timeScale: 1 },
      createdAt: 1,
      entryWindowMs: WINDOW,
    });
    // A newcomer sees no joinable match (window shut), even though a seat is free.
    expect((await reg.list('newbie')).available).toHaveLength(0);
    // But a player already seated there still sees it on Active — reconnect is never gated.
    await accounts.resolveSeat('closed', 'veteran', ['green', 'red']);
    const vet = await reg.list('veteran');
    expect(vet.active.map((s) => s.matchId)).toEqual(['closed']);
    expect(vet.active[0]!.entryOpen).toBe(false);
  });

  it('summary carries entryOpen + entryClosesInMs (large sentinel when unbounded)', async () => {
    const reg = new MatchRegistry(new MemoryAccountStore());
    reg.register(room('bounded', { days: 1 }), {
      mapId: 'duel',
      rules: { timeScale: 1 },
      createdAt: 1,
      entryWindowMs: WINDOW,
    });
    reg.register(room('unbounded', { days: 1 }), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 2 });
    const lists = await reg.list('x');
    const bounded = lists.available.find((s) => s.matchId === 'bounded')!;
    const unbounded = lists.available.find((s) => s.matchId === 'unbounded')!;
    expect(bounded.entryOpen).toBe(true);
    expect(bounded.entryClosesInMs).toBe(3 * MS_PER_DAY); // 4-day window, 1 day elapsed
    expect(unbounded.entryClosesInMs).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe('MatchRegistry — режим на строке ленты (BRW-1)', () => {
  it('modeId и kind доезжают до строки: pve_waves = pve, standard = pvp', async () => {
    const reg = new MatchRegistry(new MemoryAccountStore(), data);
    reg.register(room('pvp', { config: { timeScale: 1, modeId: 'standard' } }), {
      mapId: 'duel',
      rules: { timeScale: 1 },
      modeId: 'standard',
      createdAt: 2,
    });
    reg.register(room('pve', { config: { timeScale: 1, modeId: 'pve_waves' } }), {
      mapId: 'duel',
      rules: { timeScale: 1 },
      modeId: 'pve_waves',
      createdAt: 1,
    });
    const rows = (await reg.list(null)).available;
    // «PvE» определяется ОДНИМ правилом и на СЕРВЕРЕ: у пресета есть секция `pve`.
    expect(rows.map((r) => [r.matchId, r.modeId, r.kind])).toEqual([
      ['pvp', 'standard', 'pvp'],
      ['pve', 'pve_waves', 'pve'],
    ]);
  });

  it('матч без режима не получает ни modeId, ни kind (а не «pvp» по умолчанию)', async () => {
    // Молчание честнее догадки: строка со старого сервера или сессия, созданная до
    // режимов, обязана читаться как «режим неизвестен» и НЕ отсеиваться фильтром.
    const reg = new MatchRegistry(new MemoryAccountStore(), data);
    reg.register(room('plain'), { mapId: 'duel', rules: { timeScale: 1 }, createdAt: 1 });
    const row = (await reg.list(null)).available[0];
    expect(row?.modeId).toBeUndefined();
    expect(row?.kind).toBeUndefined();
  });

  it('неизвестный режим в мете — kind молчит, а не врёт', async () => {
    const reg = new MatchRegistry(new MemoryAccountStore(), data);
    reg.register(room('odd'), {
      mapId: 'duel',
      rules: { timeScale: 1 },
      modeId: 'no_such_mode',
      createdAt: 1,
    });
    const row = (await reg.list(null)).available[0];
    expect(row?.modeId).toBe('no_such_mode'); // что записано, то и показываем
    expect(row?.kind).toBeUndefined(); // но выводить из этого нечего
  });

  it('реестр без GameData отдаёт ленту как раньше — kind просто нет', async () => {
    // Мягкая деградация: существующие вызывающие (`new MatchRegistry(accounts)`) не
    // ломаются, лента остаётся валидной, а браузер и так умеет жить без поля.
    const reg = new MatchRegistry(new MemoryAccountStore());
    reg.register(room('m'), {
      mapId: 'duel',
      rules: { timeScale: 1 },
      modeId: 'pve_waves',
      createdAt: 1,
    });
    const row = (await reg.list(null)).available[0];
    expect(row?.modeId).toBe('pve_waves');
    expect(row?.kind).toBeUndefined();
  });
});

it('uses only the seated player’s orders and does not promise a deadline during a pause', () => {
  const match = room('arrival');
  const state = { ...match.state, scheduled: [
    { type: 'construction.complete', at: 2100, payload: { playerId: 'red' } },
    { type: 'construction.complete', at: 5100, payload: { playerId: 'green' } },
  ], fleets: { ship: { owner: 'red', movement: { arrivesAt: 1100, to: 'port' } } } } as unknown as typeof match.state;
  const clock = { running: true, gameTime: 100, wallTime: 10000, timeScale: 10 };
  expect(nextPersonalEvent(state, 'green', clock)).toEqual({ kind: 'order', at: 10500 });
  expect(nextPersonalEvent(state, 'red', clock)).toEqual({ kind: 'arrival', at: 10100 });
  expect(nextPersonalEvent(state, 'green', { ...clock, running: false })).toBeUndefined();
  expect(nextPersonalEvent(state, 'green', undefined)).toBeUndefined();
});
