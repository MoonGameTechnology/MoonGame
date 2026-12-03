import { describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { registerAvaApi, registerAvaFeed } from './avaApi';
import { AvaService } from './avaService';
import { CorpService, type CorpActor } from './corpService';
import { generatedCorpName } from './corpNames';
import {
  MemoryAvaChallengeStore,
  MemoryAvaFeedStore,
  MemoryAvaResultStore,
  MemoryAvaRosterStore,
  MemoryCorpStore,
} from './store';
import type { Identity } from './matchApi';

// AVA-2/3/4 — the AvA HTTP routes. The service owns the state machine (see
// avaService.test.ts); here we verify the HTTP contract: the session gate, the
// code→status map, and a full challenge round-trip over the wire.

function identifyByHeader(request: FastifyRequest): Promise<Identity | null> {
  const login = request.headers['x-test-user'];
  if (typeof login !== 'string' || login === '') return Promise.resolve(null);
  return Promise.resolve({ accountId: `acc-${login}`, login });
}
const as = (login: string): Record<string, string> => ({ 'x-test-user': login });
const actor = (login: string): CorpActor => ({ accountId: `acc-${login}`, login });

interface Harness {
  app: FastifyInstance;
  corpA: string;
  corpB: string;
  results: MemoryAvaResultStore;
  corps: MemoryCorpStore;
}

/** Two ready corps (A: alice head, B: bob head), each with influence, over one store. */
async function harness(influenceA = 500): Promise<Harness> {
  const store = new MemoryCorpStore();
  const challenges = new MemoryAvaChallengeStore();
  let t = 0;
  const now = (): number => ++t;
  let catalogueIndex = 0;
  const corp = new CorpService({ store, now, nameIndex: () => catalogueIndex++ , startInfluence: 0 });
  const results = new MemoryAvaResultStore();
  const service = new AvaService({
    corpStore: store,
    challengeStore: challenges,
    rosterStore: new MemoryAvaRosterStore(),
    resultStore: results,
    feedStore: new MemoryAvaFeedStore(),
    now,
    expiryMs: 1000,
    pauseMs: 1000,
  });

  const a = await corp.create(actor('alice'), 'Alliance A');
  const b = await corp.create(actor('bob'), 'Alliance B');
  if (!a.ok || !b.ok) throw new Error('harness: create failed');
  await store.addInfluence(a.corpId, influenceA);
  await store.addInfluence(b.corpId, 500);

  const app = Fastify();
  registerAvaApi(app, { service, identify: identifyByHeader, now });
  registerAvaFeed(app, { service }); // public — no session
  return { app, corpA: a.corpId, corpB: b.corpId, results, corps: store };
}

describe('AVA · readiness + challenge API', () => {
  it.each([{ format: 2, required: 100 }, { format: 3, required: 150 }])(
    'reports the selected $format-on-$format price and own treasury on insufficient influence',
    async ({ format, required }) => {
      const { app, corpB } = await harness(82);
      try {
        for (const login of ['alice', 'bob']) await app.inject({
          method: 'POST', url: '/ava/ready/corp', headers: as(login), payload: { formats: [format] },
        });
        const result = await app.inject({
          method: 'POST', url: '/ava/challenge', headers: as('alice'), payload: { target: corpB, format },
        });
        expect(result.statusCode).toBe(402);
        expect(result.json()).toEqual({ error: 'E_INSUFFICIENT', requiredInfluence: required, influence: 82 });
      } finally { await app.close(); }
    },
  );
  it('every route is session-gated: anonymous → uniform 401', async () => {
    const { app } = await harness();
    const routes = [
      { method: 'GET' as const, url: '/ava/pool' },
      { method: 'GET' as const, url: '/ava/challenges' },
      { method: 'GET' as const, url: '/ava/battles' },
      { method: 'GET' as const, url: '/ava/record/other' },
      { method: 'POST' as const, url: '/ava/ready/corp' },
      { method: 'POST' as const, url: '/ava/ready/player' },
      { method: 'POST' as const, url: '/ava/challenge', payload: { target: 'x' } },
      { method: 'POST' as const, url: '/ava/challenge/some-id/accept' },
    ];
    for (const route of routes) {
      const res = await app.inject(route);
      expect(res.statusCode, route.url).toBe(401);
    }
    await app.close();
  });

  it('drives a full challenge → accept round-trip over HTTP', async () => {
    const { app, corpA, corpB } = await harness();
    // both heads flag their corps ready
    expect(
      (await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('alice') }))
        .statusCode,
    ).toBe(200);
    expect(
      (await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('bob') })).statusCode,
    ).toBe(200);

    // the pool now shows both, with influence
    const pool = (
      await app.inject({ method: 'GET', url: '/ava/pool', headers: as('alice') })
    ).json() as {
      pool: Array<{ corpId: string; influence: number }>;
    };
    expect(pool.pool.map((c) => c.corpId).sort()).toEqual([corpA, corpB].sort());

    // alice challenges B
    const challenge = await app.inject({
      method: 'POST',
      url: '/ava/challenge',
      headers: as('alice'),
      payload: { target: corpB },
    });
    expect(challenge.statusCode).toBe(201);
    const { id } = challenge.json() as { id: string };

    // bob (target head) accepts → S2
    const accept = await app.inject({
      method: 'POST',
      url: `/ava/challenge/${id}/accept`,
      headers: as('bob'),
    });
    expect(accept.statusCode).toBe(200);
    const mine = (
      await app.inject({ method: 'GET', url: '/ava/challenges', headers: as('bob') })
    ).json() as {
      challenges: Array<{ status: string }>;
    };
    expect(mine.challenges[0]).toMatchObject({ status: 'accepted' });

    // AVA-9: the confirmed matchup shows up on the PUBLIC feed — no session header.
    const feed = (await app.inject({ method: 'GET', url: '/ava/feed' })).json() as {
      feed: Array<{ kind: string; challengerName: string; targetName: string }>;
    };
    expect(feed.feed).toHaveLength(1);
    expect(feed.feed[0]).toMatchObject({
      kind: 'matchup',
      challengerName: generatedCorpName(0),
      targetName: generatedCorpName(1),
    });
    await app.close();
  });

  it('roster window over HTTP (AVA-6): join, curate, private opponent view', async () => {
    const { app, corpB } = await harness();
    await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('alice') });
    await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('bob') });
    const challenge = await app.inject({
      method: 'POST',
      url: '/ava/challenge',
      headers: as('alice'),
      payload: { target: corpB },
    });
    const { id } = challenge.json() as { id: string };
    await app.inject({ method: 'POST', url: `/ava/challenge/${id}/accept`, headers: as('bob') });

    // anonymous → 401 on every roster route
    for (const route of [
      { method: 'GET' as const, url: `/ava/matchup/${id}` },
      { method: 'POST' as const, url: `/ava/matchup/${id}/join` },
      { method: 'POST' as const, url: `/ava/matchup/${id}/roster`, payload: { players: [] } },
    ]) {
      expect((await app.inject(route)).statusCode, route.url).toBe(401);
    }

    // alice self-enrolls; her flagged head-pick also lands via the curated route
    expect(
      (await app.inject({ method: 'POST', url: `/ava/matchup/${id}/join`, headers: as('alice') }))
        .statusCode,
    ).toBe(200);
    // curating an UNFLAGGED account → 409 E_NOT_FLAGGED (nothing changes)
    const unflagged = await app.inject({
      method: 'POST',
      url: `/ava/matchup/${id}/roster`,
      headers: as('alice'),
      payload: { players: ['acc-ghost'] },
    });
    expect(unflagged.statusCode).toBe(409);
    expect((unflagged.json() as { error: string }).error).toBe('E_NOT_FLAGGED');
    // malformed list → 409, fail-secure
    expect(
      (
        await app.inject({
          method: 'POST',
          url: `/ava/matchup/${id}/roster`,
          headers: as('alice'),
          payload: { players: [42] },
        })
      ).statusCode,
    ).toBe(409);

    // bob (target side) sees only alice's HEADCOUNT, not her roster rows
    const view = (
      await app.inject({ method: 'GET', url: `/ava/matchup/${id}`, headers: as('bob') })
    ).json() as { side: string; mine: unknown[]; counts: Record<string, number> };
    expect(view.side).toBe('target');
    expect(view.mine).toHaveLength(0);
    expect(view.counts).toEqual({ challenger: 1, target: 0 });

    // an outsider is not a party → 403
    expect(
      (await app.inject({ method: 'GET', url: `/ava/matchup/${id}`, headers: as('carol') }))
        .statusCode,
    ).toBe(403);
    await app.close();
  });

  it('battle formats over HTTP (CORP-7): readiness formats, the challenge format', async () => {
    const { app, corpB } = await harness();
    const post = (url: string, who: string, payload?: object) =>
      app.inject({ method: 'POST', url, headers: as(who), ...(payload ? { payload } : {}) });
    // A malformed list → 400; a format above 3 на 3 without the operations center → 409.
    const long = { formats: Array.from({ length: 17 }, () => 2) };
    for (const payload of [{ formats: 'all' }, { formats: [2.5] }, { formats: [] }, long]) {
      const res = await post('/ava/ready/corp', 'bob', payload);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: 'E_FORMAT' });
    }
    const locked = await post('/ava/ready/corp', 'bob', { formats: [2, 5] });
    expect(locked.statusCode).toBe(409);
    expect(locked.json()).toEqual({ error: 'E_FORMAT_LOCKED' });
    expect((await post('/ava/ready/corp', 'bob', { formats: [3] })).statusCode).toBe(200);
    expect((await post('/ava/ready/corp', 'alice')).statusCode).toBe(200);
    const pool = (
      await app.inject({ method: 'GET', url: '/ava/pool', headers: as('alice') })
    ).json() as { pool: Array<{ corpId: string; formats: number[] }> };
    expect(pool.pool.find((c) => c.corpId === corpB)?.formats).toEqual([3]);

    // The challenge: a malformed format → 400; one the target does not play → 409.
    const bad = await post('/ava/challenge', 'alice', { target: corpB, format: 'big' });
    expect(bad.statusCode).toBe(400);
    const notCommon = await post('/ava/challenge', 'alice', { target: corpB, format: 2 });
    expect(notCommon.statusCode).toBe(409);
    expect(notCommon.json()).toEqual({ error: 'E_NO_COMMON_FORMAT' });
    // No format → the smallest the target plays, at its price.
    expect((await post('/ava/challenge', 'alice', { target: corpB })).statusCode).toBe(201);
    const mine = (
      await app.inject({ method: 'GET', url: '/ava/challenges', headers: as('alice') })
    ).json() as { challenges: Array<{ format: number; cost: number }> };
    expect(mine.challenges[0]).toMatchObject({ format: 3, cost: 150 });
    await app.close();
  });

  it('maps stable codes to statuses: not-ready 409, self 400, forbidden 403', async () => {
    const { app, corpA, corpB } = await harness();
    // challenge before anyone is ready → 409 E_NOT_READY
    const notReady = await app.inject({
      method: 'POST',
      url: '/ava/challenge',
      headers: as('alice'),
      payload: { target: corpB },
    });
    expect(notReady.statusCode).toBe(409);
    expect((notReady.json() as { error: string }).error).toBe('E_NOT_READY');

    await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('alice') });
    await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('bob') });

    // self-challenge → 400
    const self = await app.inject({
      method: 'POST',
      url: '/ava/challenge',
      headers: as('alice'),
      payload: { target: corpA },
    });
    expect(self.statusCode).toBe(400);

    // a non-head cannot flag the corp → 403
    const carol = await app.inject({
      method: 'POST',
      url: '/ava/ready/corp',
      headers: as('carol'),
    });
    expect(carol.statusCode).toBe(403);
    await app.close();
  });

  it('the challenger head withdraws an unanswered challenge over HTTP; the target cannot', async () => {
    const { app, corpB } = await harness();
    await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('alice') });
    await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('bob') });
    const challenge = await app.inject({
      method: 'POST',
      url: '/ava/challenge',
      headers: as('alice'),
      payload: { target: corpB },
    });
    const { id } = challenge.json() as { id: string };
    const bob = await app.inject({ method: 'POST', url: `/ava/challenge/${id}/withdraw`, headers: as('bob') });
    expect(bob.statusCode).toBe(403);
    const alice = await app.inject({ method: 'POST', url: `/ava/challenge/${id}/withdraw`, headers: as('alice') });
    expect(alice.statusCode).toBe(200);
    const again = await app.inject({ method: 'POST', url: `/ava/challenge/${id}/withdraw`, headers: as('alice') });
    expect(again.statusCode).toBe(409);
    const tab = await app.inject({ method: 'GET', url: '/ava/battles', headers: as('alice') });
    expect(tab.json()).toMatchObject({ challenges: [{ id, status: 'cancelled' }] });
    await app.close();
  });

  it('the battles tab over HTTP (CORP-9): a closed challenge stays listed, members only', async () => {
    const { app, corpB } = await harness();
    await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('alice') });
    await app.inject({ method: 'POST', url: '/ava/ready/corp', headers: as('bob') });
    const challenge = await app.inject({
      method: 'POST',
      url: '/ava/challenge',
      headers: as('alice'),
      payload: { target: corpB },
    });
    const { id } = challenge.json() as { id: string };
    await app.inject({ method: 'POST', url: `/ava/challenge/${id}/decline`, headers: as('bob') });

    const tab = await app.inject({ method: 'GET', url: '/ava/battles', headers: as('alice') });
    expect(tab.statusCode).toBe(200);
    expect(tab.json()).toMatchObject({
      ready: { corp: true, formats: [2], player: false, players: [] },
      challenges: [{ id, status: 'declined' }],
      results: [],
      tally: [],
      names: { [corpB]: generatedCorpName(1) },
    });
    // carol belongs to no corp: no battles to show her
    const carol = await app.inject({ method: 'GET', url: '/ava/battles', headers: as('carol') });
    expect(carol.statusCode).toBe(403);
    expect(carol.json()).toEqual({ error: 'E_FORBIDDEN' });
    await app.close();
  });
});

it('shows an outsider the full record and pages settled battles from this corporation’s side', async () => {
  const { app, corpA, corpB, results, corps } = await harness();
  const url = '/ava/record/' + corpA;
  const read = (path: string) => app.inject({ method: 'GET', url: path, headers: as('visitor') });
  try {
    expect((await read(url)).json()).toEqual({ wins: 0, losses: 0, draws: 0, battles: [], next: null });
    expect((await read('/ava/record/missing')).statusCode).toBe(404);
    for (let i = 0; i < 12; i++) {
      await results.record({
        matchupId: 'match-' + String(i).padStart(2, '0'), at: 100,
        challengerCorp: i % 2 ? corpA : corpB, targetCorp: i % 2 ? corpB : corpA,
        winnerCorp: [corpA, null, corpB][i % 3]!, format: i % 2 ? 3 : undefined,
        bonus: 999,
      });
    }
    await results.record({ matchupId: 'other', at: 200, challengerCorp: corpB, targetCorp: 'third', winnerCorp: corpB });
    await corps.removeCorp(corpB);
    const first = (await read(url)).json();
    expect(first).toMatchObject({ wins: 4, losses: 4, draws: 4, next: { at: 100, id: 'match-09' } });
    expect(first.battles).toHaveLength(10);
    expect(first.battles[0]).toEqual({ opponent: generatedCorpName(1), at: 100, format: 2, outcome: 'win' });
    expect(first.battles[1]).toEqual({ opponent: generatedCorpName(1), at: 100, format: 3, outcome: 'draw' });
    await results.record({ matchupId: 'newer', at: 110, challengerCorp: corpA, targetCorp: corpB, winnerCorp: null });
    const tail = (await read(url + '?at=100&id=match-09')).json();
    expect(tail.next).toBeNull();
    expect(tail.battles.map((r: { outcome: string }) => r.outcome)).toEqual(['draw', 'loss']);
    for (const q of ['?at=100', '?id=x', '?at=NaN&id=x']) expect((await read(url + q)).statusCode).toBe(400);
  } finally { await app.close(); }
});
