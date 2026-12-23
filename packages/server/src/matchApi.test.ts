import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import {
  registerMatchApi,
  registerSeatsApi,
  type JoinFailure,
  type MatchApiDeps,
  type SeatView,
  type SeatsApiDeps,
} from './matchApi';

// SV-2.4 — the create/join HTTP routes. The route layer maps the deps' results to HTTP;
// the deps (seed a match, resolve a seat, mint a token) are wired in main.ts.

function appWith(deps: MatchApiDeps) {
  const app = Fastify();
  registerMatchApi(app, deps);
  return app;
}

const denyJoin: MatchApiDeps['join'] = () => Promise.resolve({ error: 'E_NO_MATCH' });

describe('SV-2.4 · match API', () => {
  it('refuses offensive legacy nicknames and malformed choices before claiming a seat', async () => {
    let claims = 0;
    const app = appWith({ join: async () => { claims++; return { playerId: 'p1', token: 't' }; } });
    try {
      for (const nick of ['f_u_c_k', 'mуdаk', '<img>', 'safe\u202Ename']) {
        const r = await app.inject({ method: 'GET', url: `/matches/m/join?nick=${encodeURIComponent(nick)}` });
        expect(r.statusCode).toBe(400);
        expect(r.json()).toEqual({ error: 'E_BAD_NICKNAME' });
      }
      for (const query of ['sci=a&sci=b', 'slot=a&slot=b', 'faction=<script>', 'sci=a,b,c']) {
        const r = await app.inject({ method: 'GET', url: `/matches/m/join?nick=pilot&${query}` });
        expect(r.statusCode).toBe(400);
        expect(r.json()).toEqual({ error: 'E_BAD_REQUEST' });
      }
      expect(claims).toBe(0);
    } finally { await app.close(); }
  });
  it('POST /matches creates a match and returns its id + seats', async () => {
    const app = appWith({
      createMatch: () => Promise.resolve({ matchId: 'm-1', seats: ['green', 'red'] }),
      join: denyJoin,
    });
    const res = await app.inject({ method: 'POST', url: '/matches' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ matchId: 'm-1', seats: ['green', 'red'] });
    await app.close();
  });

  it('passes the normalized title and the authenticated creator, refusing invalid titles', async () => {
    const seen: unknown[] = [];
    const app = appWith({
      identify: async () => ({ accountId: 'owner', login: 'Owner' }), ongoingCreatedMatchIds: async () => [],
      createMatch: async choice => { seen.push(choice); return { matchId: 'm', seats: [] }; }, join: denyJoin,
    });
    for (const name of ['  Орбита «А»  ', '   ', null, 'x'.repeat(49), 'A\nB', 'fuck']) {
      const res = await app.inject({ method: 'POST', url: '/matches', payload: { name, creatorAccountId: 'forged' } });
      if (res.statusCode !== 200) expect(res.json()).toEqual({ error: 'E_BAD_MATCH_NAME' });
    }
    expect(seen).toEqual([{ name: 'Орбита «А»', creatorAccountId: 'owner' }, { creatorAccountId: 'owner' }]);
    await app.close();
  });

  it('passes roster bot consent only when explicitly enabled for a supported public map', async () => {
    const seen: unknown[] = [];
    const app = appWith({
      identify: async () => ({ accountId: 'owner', login: 'Owner' }),
      join: denyJoin,
      mapIds: ['ffa-4', 'ffa-20', 'ffa-50'],
      settings: { rosterBots: true },
      createMatch: async choice => { seen.push(choice); return { matchId: 'm', seats: [] }; },
    });
    try {
      const capability = await app.inject({ method: 'GET', url: '/matches/capabilities' });
      expect(capability.json().settings.rosterBots).toBe(true);
      for (const [payload, statusCode] of [
        [{ mapId: 'ffa-20' }, 200],
        [{ mapId: 'ffa-50', rosterBots: false }, 200],
        [{ mapId: 'ffa-4', rosterBots: true }, 400],
        [{ mapId: 'ffa-20', rosterBots: 'true' }, 400],
        [{ mapId: 'ffa-20', rosterBots: true }, 200],
        [{ mapId: 'ffa-50', rosterBots: true }, 200],
      ] as const) {
        const res = await app.inject({ method: 'POST', url: '/matches', payload });
        expect(res.statusCode).toBe(statusCode);
      }
      expect(seen).toEqual([
        { mapId: 'ffa-20' },
        { mapId: 'ffa-50' },
        { mapId: 'ffa-20', rosterBots: true },
        { mapId: 'ffa-50', rosterBots: true },
      ]);
    } finally { await app.close(); }
  });

  it('passes only allowlisted maps to creation and rejects bad requests before seeding', async () => {
    const seen: unknown[] = [];
    const app = appWith({
      mapIds: ['nexus', 'frontier-50'],
      createMatch: (req) => { seen.push(req); return Promise.resolve({ matchId: 'm', seats: [] }); },
      join: denyJoin,
    });
    const valid = await app.inject({ method: 'POST', url: '/matches', payload: { mapId: 'frontier-50' } });
    expect(valid.statusCode).toBe(200);
    expect(seen).toEqual([{ mapId: 'frontier-50' }]);
    for (const mapId of ['frontier-100', 'missing', '__proto__', 100, null, {}]) {
      const bad = await app.inject({ method: 'POST', url: '/matches', payload: { mapId } });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toEqual({ error: 'E_UNKNOWN_MAP' });
    }
    expect(seen).toHaveLength(1);
    await app.close();
  });

  // BRW-0: режим выбирается тем же способом, что и карта, и проверяется ДО посева.
  // Неизвестный режим обязан отбиться здесь: `resolveMatchConfig` в конструкторе
  // комнаты бросит `E_UNKNOWN_MODE` уже ПОСЛЕ того, как партия засеяна и уложена в
  // стор, — вызывающий получил бы 500, а стор недорождённый матч.
  it('режим проверяется по каталогу и доезжает до создания вместе с картой', async () => {
    const seen: unknown[] = [];
    const app = appWith({
      mapIds: ['nexus'],
      modeIds: ['standard', 'pve_waves'],
      createMatch: (req) => {
        seen.push(req);
        return Promise.resolve({ matchId: 'm', seats: [] });
      },
      join: denyJoin,
    });
    const ok = await app.inject({
      method: 'POST',
      url: '/matches',
      payload: { mapId: 'nexus', modeId: 'pve_waves' },
    });
    expect(ok.statusCode).toBe(200);
    expect(seen).toEqual([{ mapId: 'nexus', modeId: 'pve_waves' }]);

    // Режим без карты — законный запрос: карта останется хостовой по умолчанию.
    await app.inject({ method: 'POST', url: '/matches', payload: { modeId: 'standard' } });
    expect(seen[1]).toEqual({ modeId: 'standard' });

    for (const modeId of ['no_such_mode', 'PVE_WAVES', '__proto__', 7, null, {}]) {
      const bad = await app.inject({ method: 'POST', url: '/matches', payload: { modeId } });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toEqual({ error: 'E_UNKNOWN_MODE' });
    }
    expect(seen).toHaveLength(2); // ни один плохой запрос не дошёл до посева
    await app.close();
  });

  it('хост без списка режимов не принимает режим вовсе — выбора он не предлагает', async () => {
    const app = appWith({
      createMatch: () => Promise.resolve({ matchId: 'm', seats: [] }),
      join: denyJoin,
    });
    const bad = await app.inject({
      method: 'POST',
      url: '/matches',
      payload: { modeId: 'standard' },
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: 'E_UNKNOWN_MODE' });
    // …а запрос без режима по-прежнему проходит: поведение старых клиентов не тронуто.
    const ok = await app.inject({ method: 'POST', url: '/matches' });
    expect(ok.statusCode).toBe(200);
    await app.close();
  });

  it('скорость и действия за золото принимаются только у хоста, который их объявил', async () => {
    const seen: unknown[] = [];
    const app = appWith({
      mapIds: ['nexus'],
      settings: { speeds: [1, 4, 24], defaultSpeed: 24, goldActions: true },
      createMatch: (req) => { seen.push(req); return Promise.resolve({ matchId: 'm', seats: [] }); },
      join: denyJoin,
    });
    const ok = await app.inject({
      method: 'POST', url: '/matches', payload: { mapId: 'nexus', timeScale: 4, goldActions: false },
    });
    expect(ok.statusCode).toBe(200);
    expect(seen).toEqual([{ mapId: 'nexus', timeScale: 4, goldActions: false }]);
    for (const timeScale of [3, 0, -1, 1e9, '4', null, 4.5]) {
      const bad = await app.inject({ method: 'POST', url: '/matches', payload: { timeScale } });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toEqual({ error: 'E_BAD_SPEED' });
    }
    for (const goldActions of ['true', 1, null]) {
      const bad = await app.inject({ method: 'POST', url: '/matches', payload: { goldActions } });
      expect(bad.statusCode).toBe(400);
      expect(bad.json()).toEqual({ error: 'E_BAD_SETTINGS' });
    }
    const caps = await app.inject({ method: 'GET', url: '/matches/capabilities' });
    expect(caps.json()).toEqual({
      canCreate: true,
      settings: { speeds: [1, 4, 24], defaultSpeed: 24, goldActions: true },
    });
    expect(seen).toHaveLength(1);
    await app.close();

    // Хост без настроек: поля в теле — отказ, а в возможностях их нет.
    const plain = appWith({ createMatch: () => Promise.resolve({ matchId: 'm', seats: [] }), join: denyJoin });
    expect((await plain.inject({ method: 'POST', url: '/matches', payload: { timeScale: 4 } })).statusCode).toBe(400);
    expect((await plain.inject({ method: 'POST', url: '/matches', payload: { goldActions: true } })).statusCode).toBe(400);
    expect((await plain.inject({ method: 'GET', url: '/matches/capabilities' })).json()).toEqual({ canCreate: true });
    await plain.close();
  });

  it('GET /matches/:id/join returns a seat + token for a nick', async () => {
    const app = appWith({
      createMatch: () => Promise.resolve({ matchId: 'm-1', seats: [] }),
      join: (matchId, { nick }) => Promise.resolve({ playerId: 'green', token: `tok:${matchId}:${nick}` }),
    });
    const res = await app.inject({ method: 'GET', url: '/matches/m-1/join?nick=alice' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ playerId: 'green', token: 'tok:m-1:alice' });
    await app.close();
  });

  // ADDR-2/ENTRY-4: выбор с экрана входа едет в АДРЕСЕ, а роут обязан донести его до
  // резолвера мест. Цепочка «ссылка → клиент → роут → заявка» была собрана с обоих концов
  // и не проверена ни разу посередине: клиент `sci` не переносил вовсе, а этот разбор не
  // покрывал ни один тест.
  it('доносит выбор из адреса до резолвера: место, дом и совет учёных', async () => {
    let seen: unknown = null;
    const app = appWith({
      createMatch: () => Promise.resolve({ matchId: 'm-1', seats: [] }),
      join: (_matchId, req) => {
        seen = req;
        return Promise.resolve({ playerId: 'p2', token: 'tok' });
      },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/matches/m-1/join?nick=alice&slot=p2&faction=azure&sci=overseer,polymath',
    });
    expect(res.statusCode).toBe(200);
    expect(seen).toMatchObject({
      preferredSlot: 'p2',
      preferredFaction: 'azure',
      preferredScientists: ['overseer', 'polymath'],
    });
    await app.close();
  });

  it('пустой sci — это «не выбирал», а не «выбрал пусто»', async () => {
    const seen: Array<Record<string, unknown>> = [];
    const app = appWith({
      createMatch: () => Promise.resolve({ matchId: 'm-1', seats: [] }),
      join: (_matchId, req) => {
        seen.push(req as unknown as Record<string, unknown>);
        return Promise.resolve({ playerId: 'p2', token: 'tok' });
      },
    });
    await app.inject({ method: 'GET', url: '/matches/m-1/join?nick=alice&sci=' });
    expect(seen[0]).not.toHaveProperty('preferredScientists');
    await app.close();
  });

  it('rejects a join with no nick (400)', async () => {
    const app = appWith({
      createMatch: () => Promise.resolve({ matchId: 'm', seats: [] }),
      join: denyJoin,
    });
    const res = await app.inject({ method: 'GET', url: '/matches/m-1/join' });
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: 'E_NICK_REQUIRED' });
    await app.close();
  });

  it('maps join failures to stable statuses', async () => {
    const cases: Array<[JoinFailure['error'], number]> = [
      ['E_NO_MATCH', 404],
      ['E_MATCH_FULL', 409],
      ['E_NOT_ROSTERED', 403],
      ['E_ENTRY_CLOSED', 403],
      ['E_AUTH_DISABLED', 501],
    ];
    for (const [error, status] of cases) {
      const app = appWith({
        createMatch: () => Promise.resolve({ matchId: 'm', seats: [] }),
        join: () => Promise.resolve({ error }),
      });
      const res = await app.inject({ method: 'GET', url: '/matches/m/join?nick=a' });
      expect(res.statusCode, error).toBe(status);
      expect(res.json()).toEqual({ error });
      await app.close();
    }
  });

  it('omitting createMatch leaves POST /matches unmounted, but join still serves', async () => {
    // A host that seeds matches out of band (netserver, NETA2-7) exposes join alone.
    const app = appWith({
      join: (matchId, { nick }) => Promise.resolve({ playerId: 'green', token: `tok:${matchId}:${nick}` }),
    });
    expect((await app.inject({ method: 'POST', url: '/matches' })).statusCode).toBe(404); // not mounted
    const res = await app.inject({ method: 'GET', url: '/matches/m/join?nick=a' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ playerId: 'green', token: 'tok:m:a' });
    await app.close();
  });

  it('rate-limits create+join per IP over a shared window (429 past the cap)', async () => {
    const app = appWith({
      createMatch: () => Promise.resolve({ matchId: 'm', seats: [] }),
      join: (_matchId, nick) => Promise.resolve({ playerId: 'green', token: `tok:${nick}` }),
      now: () => 1_000, // frozen clock → all attempts fall in one window
      rateMax: 2, // create+join share the budget
    });
    // Two attempts pass (one create, one join), the third is throttled.
    expect((await app.inject({ method: 'POST', url: '/matches' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/matches/m/join?nick=a' })).statusCode).toBe(200);
    const throttled = await app.inject({ method: 'POST', url: '/matches' });
    expect(throttled.statusCode).toBe(429);
    expect(throttled.json()).toEqual({ error: 'E_RATE_LIMIT' });
    await app.close();
  });

  it('a fresh window clears the throttle', async () => {
    let clock = 0;
    const app = appWith({
      createMatch: () => Promise.resolve({ matchId: 'm', seats: [] }),
      join: denyJoin,
      now: () => clock,
      rateMax: 1,
      rateWindowMs: 1_000,
    });
    expect((await app.inject({ method: 'POST', url: '/matches' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'POST', url: '/matches' })).statusCode).toBe(429);
    clock = 1_000; // window elapsed → budget refills
    expect((await app.inject({ method: 'POST', url: '/matches' })).statusCode).toBe(200);
    await app.close();
  });
});

describe('create quota per account', () => {
  /** A host whose matches stay running until the test ends them. */
  function quotaApp(createQuota = 2) {
    const running = new Set<string>();
    let n = 0;
    let release: (() => void) | undefined;
    const app = appWith({
      createMatch: async () => {
        if (release === undefined) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        const matchId = `m-${++n}`;
        running.add(matchId);
        return { matchId, seats: [] };
      },
      join: denyJoin,
      identify: (request) => {
        const who = request.headers['x-as'];
        return Promise.resolve(
          typeof who === 'string' ? { accountId: `acct:${who}`, login: who } : null,
        );
      },
      ongoingMatchIds: () => Promise.resolve([...running]),
      createQuota,
      rateMax: 1_000,
    });
    const create = (who: string) =>
      app.inject({ method: 'POST', url: '/matches', headers: { 'x-as': who } });
    const open = () => {
      release?.();
      release = () => {};
    };
    return { app, running, create, open };
  }

  it('refuses an account past its running matches, and frees a slot when one ends', async () => {
    const { app, running, create, open } = quotaApp();
    open();
    expect((await create('alice')).statusCode).toBe(200);
    expect((await create('alice')).statusCode).toBe(200);
    const refused = await create('alice');
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toEqual({ error: 'E_MATCH_QUOTA' });
    expect(running.size).toBe(2); // nothing seeded for the refused request
    expect((await create('bob')).statusCode).toBe(200); // the quota is per account
    running.delete('m-1'); // alice's first match ended
    expect((await create('alice')).statusCode).toBe(200);
    await app.close();
  });

  it('parallel requests cannot all pass the check', async () => {
    const { app, running, create, open } = quotaApp();
    const pending = [create('alice'), create('alice'), create('alice')];
    await new Promise((resolve) => setTimeout(resolve, 10));
    open();
    const codes = (await Promise.all(pending)).map((res) => res.statusCode).sort();
    expect(codes).toEqual([200, 200, 429]);
    expect(running.size).toBe(2);
    await app.close();
  });

  it('a match created while the list was being read still counts', async () => {
    const running = new Set<string>();
    let n = 0;
    const app = appWith({
      createMatch: () => {
        const matchId = `m-${++n}`;
        running.add(matchId);
        return Promise.resolve({ matchId, seats: [] });
      },
      join: denyJoin,
      identify: () => Promise.resolve({ accountId: 'acct:alice', login: 'alice' }),
      // A slow store: the answer is what was running when the read began.
      ongoingMatchIds: () => {
        const snapshot = [...running];
        return new Promise((resolve) => setTimeout(() => resolve(snapshot), 20));
      },
      createQuota: 2,
      rateMax: 1_000,
    });
    expect((await app.inject({ method: 'POST', url: '/matches' })).statusCode).toBe(200);
    const codes = (
      await Promise.all([
        app.inject({ method: 'POST', url: '/matches' }),
        app.inject({ method: 'POST', url: '/matches' }),
      ])
    )
      .map((res) => res.statusCode)
      .sort();
    expect(codes).toEqual([200, 429]);
    expect(running.size).toBe(2);
    await app.close();
  });
});

// ADDR-6 — the seat layout is pre-join browsing for a match you may still enter (REL-7),
// and intel about strangers' homeworlds for one you may not. The route tells those apart.

/** Two seats, one of them free — a match a newcomer could still join. */
const SEATS: SeatView[] = [
  { playerId: 'p1', name: 'alice', faction: 'solar', start: 'planet-1', taken: true },
  { playerId: 'p2', name: '', faction: 'void', start: 'planet-2', taken: false },
];

/** Every seat claimed — nothing left to browse for, whatever the entry window says. */
const FULL: SeatView[] = SEATS.map((s) => ({ ...s, taken: true }));

function seatsApp(deps: Partial<SeatsApiDeps> = {}) {
  const app = Fastify();
  registerSeatsApi(app, {
    seats: () => Promise.resolve({ seats: SEATS, ended: false }),
    entryOpen: () => true,
    seatOf: (_matchId, login) => Promise.resolve(login === 'alice' ? 'p1' : null),
    ...deps,
  });
  return app;
}

/** An `identify` hook that trusts a bare `?as=` — a stand-in for a verified session. */
const identifyAs: SeatsApiDeps['identify'] = (request) => {
  const who = (request.query as { as?: string }).as;
  return Promise.resolve(who ? { accountId: `acct:${who}`, login: who } : null);
};

describe('ADDR-6 · seat layout API', () => {
  it('serves an open match to an anonymous caller (REL-7 pre-join picking)', async () => {
    const app = seatsApp();
    const res = await app.inject({ method: 'GET', url: '/matches/m-1/seats' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ seats: [{ ...SEATS[0], name: '', faction: '' }, SEATS[1]] });
    await app.close();
  });

  it('refuses an unauthenticated request for a running match by its id', async () => {
    // The heart of the hole: knowing a match id is not a right to read it. The id is
    // public (it rides in the `?join=` deep link and the open-matches feed), so an
    // anonymous `curl` used to lift every player's faction AND homeworld out of a
    // session it had no part in — intel `visibleState()` keeps behind fog in game.
    const app = seatsApp({ entryOpen: () => false });
    const res = await app.inject({ method: 'GET', url: '/matches/m-1/seats' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'E_FORBIDDEN' });
    expect(res.body).not.toContain('planet-1'); // no layout leaks alongside the refusal
    await app.close();
  });

  it('serves a running match to a player who holds a seat in it', async () => {
    // A seated player re-entering their own session goes through the picker too, so
    // closing the hole must not lock them out of their own match.
    const app = seatsApp({ entryOpen: () => false, identify: identifyAs });
    const res = await app.inject({ method: 'GET', url: '/matches/m-1/seats?as=alice' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ seats: SEATS });
    await app.close();
  });

  it('refuses a running match to a logged-in stranger', async () => {
    // Authenticated is not the same as entitled: a valid session with no seat here
    // is exactly the account-path version of the anonymous reader above.
    const app = seatsApp({ entryOpen: () => false, identify: identifyAs });
    const res = await app.inject({ method: 'GET', url: '/matches/m-1/seats?as=mallory' });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'E_FORBIDDEN' });
    await app.close();
  });

  it('treats a full match as closed even inside its entry window', async () => {
    // «Open for entry» means a chair is actually claimable. A full session is one
    // nobody may enter, so its layout is intel like any other running match's.
    const app = seatsApp({
      seats: () => Promise.resolve({ seats: FULL, ended: false }),
      entryOpen: () => true,
    });
    expect((await app.inject({ method: 'GET', url: '/matches/m-1/seats' })).statusCode).toBe(403);
    await app.close();
  });

  it('treats an ended match as closed even inside its entry window', async () => {
    const app = seatsApp({
      seats: () => Promise.resolve({ seats: SEATS, ended: true }),
      entryOpen: () => true,
    });
    expect((await app.inject({ method: 'GET', url: '/matches/m-1/seats' })).statusCode).toBe(403);
    await app.close();
  });

  it('reports an unknown match as E_NO_MATCH (404)', async () => {
    const app = seatsApp({ seats: () => Promise.resolve(null) });
    const res = await app.inject({ method: 'GET', url: '/matches/nope/seats' });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'E_NO_MATCH' });
    await app.close();
  });

  it('without `identify`, falls back to the `?nick=` seat check', async () => {
    // The nick host has no authentication at all, so this is participation, not proof —
    // the same posture `registerBrowserApi`'s archive intents already take. It keeps a
    // seated player's own running session readable where sessions do not exist.
    const app = seatsApp({ entryOpen: () => false });
    expect(
      (await app.inject({ method: 'GET', url: '/matches/m-1/seats?nick=alice' })).statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'GET', url: '/matches/m-1/seats?nick=mallory' })).statusCode,
    ).toBe(403);
    await app.close();
  });

  it('ignores a blank or repeated nick rather than reading it as a seat holder', async () => {
    // `?nick=&nick=` parses to an array, `?nick=` to '' — both are «no nick given»,
    // and neither may reach `seatOf` as a login (fail-secure, like the join route).
    const seatOf: SeatsApiDeps['seatOf'] = (_m, login) =>
      Promise.resolve(login === '' ? 'p1' : null); // a store that would answer '' → seat
    const app = seatsApp({ entryOpen: () => false, seatOf });
    expect((await app.inject({ method: 'GET', url: '/matches/m/seats?nick=' })).statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'GET', url: '/matches/m/seats?nick=a&nick=b' })).statusCode,
    ).toBe(403);
    await app.close();
  });
});

describe('M5.3 · the drawn layout for the seat preview', () => {
  const drawn = { map: { id: 'ffa-4' }, junctions: {} };
  const withLayout = (deps: Partial<SeatsApiDeps> = {}) =>
    seatsApp({
      seats: () => Promise.resolve({ seats: SEATS, ended: false, mapId: 'ffa-4', layoutSeed: 'm-1' }),
      layout: (mapId, seed) => Promise.resolve(mapId === 'ffa-4' && seed === 'm-1' ? drawn : null),
      ...deps,
    });

  it('serves the board the seats name to whoever may read the seats', async () => {
    const app = withLayout();
    const res = await app.inject({ method: 'GET', url: '/matches/m-1/layout' });
    expect([res.statusCode, res.json()]).toEqual([200, drawn]);
    await app.close();
  });

  it('refuses whom the seats refuse, and answers 404 where there is no drawn board', async () => {
    const closed = withLayout({ entryOpen: () => false });
    expect((await closed.inject({ method: 'GET', url: '/matches/m-1/layout' })).statusCode).toBe(403);
    expect((await closed.inject({ method: 'GET', url: '/matches/m-1/layout?nick=alice' })).statusCode).toBe(200);
    await closed.close();
    const authored = withLayout({ seats: () => Promise.resolve({ seats: SEATS, ended: false, mapId: 'nexus' }) });
    const res = await authored.inject({ method: 'GET', url: '/matches/m-1/layout' });
    expect([res.statusCode, res.json()]).toEqual([404, { error: 'E_NO_LAYOUT' }]);
    await authored.close();
    const none = seatsApp();
    expect((await none.inject({ method: 'GET', url: '/matches/m-1/layout' })).statusCode).toBe(404);
    await none.close();
  });
});
