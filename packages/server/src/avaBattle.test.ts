import { arsenalSnapshotOf } from './arsenal';
import { CorpArsenalService } from './corpArsenalService';
import { describe, expect, it, vi } from 'vitest';
import { getStance, mapVictoryRules, type Action } from '@void/shared-core';
import { AvaOrchestrator } from './avaOrchestrator';
import { AvaService } from './avaService';
import { CorpService, type CorpActor } from './corpService';
import type { RoomPeer } from './matchRoom';
import { createStores, snapshotOf } from './persistence';
import type { LoadedMatch } from './roomRegistry';
import { createDevMatch, loadAvaMaps, loadShippedData, MODULE_MANIFEST_VERSION } from './scenario';
import {
  createAvaRoom,
  createMatchLoader,
  declareAvaWar,
  type MatchExtras,
} from './serverWiring';
import { MemoryArsenalStore, MemoryMatchStore, MemoryReceiptStore } from './store';

// CORP-4 — one corporation battle from the lock to the settlement, on the host's own
// composition: the roster sweep locks the matchup, the orchestrator raises the session
// (`createAvaRoom`), the match loader brings it up like any match (and again after a
// restart), the war sweep opens the war, the session cap ends it, and the ended snapshot
// settles the matchup. Before CORP-4 the chain broke at the load: the state was pinned to
// a module graph the loader refuses, the room read the wall clock as world time and ended
// on its first tick, and the victory counted every seat for itself.

const data = loadShippedData();
const avaMaps = loadAvaMaps(data);
const DAY = 24 * 60 * 60 * 1000;
const A_HEAD: CorpActor = { accountId: 'a-head', login: 'ahead' };
const A_MEMBER: CorpActor = { accountId: 'a-mem', login: 'amember' };
const B_HEAD: CorpActor = { accountId: 'b-head', login: 'bhead' };
const B_MEMBER: CorpActor = { accountId: 'b-mem', login: 'bmember' };

function move(playerId: string, fleetId: string, to: string): Action {
  return {
    id: `move:${fleetId}:${to}`,
    type: 'fleet.move',
    playerId,
    payload: { fleetId, to },
    issuedAt: 0,
  };
}

describe('AvA battle end to end (CORP-4)', () => {
  it('raises, loads, opens the war and settles a battle by its sides', async () => {
    let wall = Date.UTC(2026, 9, 22);
    const now = (): number => wall;
    const stores = await createStores({});
    const corp = new CorpService({ store: stores.corpStore, now , startInfluence: 0 });
    const ava = new AvaService({
      corpStore: stores.corpStore,
      challengeStore: stores.challengeStore,
      rosterStore: stores.rosterStore,
      resultStore: stores.resultStore,
      feedStore: stores.feedStore,
      now,
    });

    // Corp A (head + member) challenges corp B (head + member) to a 2-on-2, the format
    // both play without buildings (CORP-7). B's member never gives an order.
    const a = await corp.create(A_HEAD, 'Alliance A');
    const b = await corp.create(B_HEAD, 'Alliance B');
    if (!a.ok || !b.ok) throw new Error('fixture: create failed');
    await corp.apply(A_MEMBER, a.corpId);
    await corp.accept(A_HEAD, a.corpId, A_MEMBER.accountId);
    await corp.apply(B_MEMBER, b.corpId);
    await corp.accept(B_HEAD, b.corpId, B_MEMBER.accountId);
    await stores.corpStore.addInfluence(a.corpId, 500);
    await ava.setCorpReady(A_HEAD);
    await ava.setCorpReady(B_HEAD);
    const ch = await ava.challenge(A_HEAD, b.corpId);
    if (!ch.ok) throw new Error('fixture: challenge failed');
    expect((await ava.accept(B_HEAD, ch.id)).ok).toBe(true);
    for (const who of [A_HEAD, A_MEMBER, B_HEAD, B_MEMBER]) {
      expect((await ava.join(who, ch.id)).ok).toBe(true);
    }
    wall += DAY; // the roster window closes
    expect(await ava.sweepRosters()).toEqual({ locked: 1, cancelled: 0 });

    const rewardSource = vi.fn(async (id: string) => (await stores.store.load(id))?.status);
    const load = createMatchLoader({
      unversionedTestHost: true, stores, data, now,
      matchExtras: async (id) => ({ onEnd: () => { void rewardSource(id); } }),
    });
    let live: LoadedMatch | null = null;
    const maps = structuredClone(avaMaps.retired);
    const arena = maps.find((map) => map.id === 'ava-2v2-1')!;
    arena.sectors.west!.kind = 'asteroid';
    arena.sectors.east!.kind = 'asteroid';
    const orch = new AvaOrchestrator({
      challengeStore: stores.challengeStore,
      rosterStore: stores.rosterStore,
      sessionStore: stores.sessionStore,
      data,
      // The chain, not the map, is under test: the small authored 2 на 2 the catalog no
      // longer plays keeps the orders below short (CORP-8 plays 2 на 2 on `team-2v2`).
      maps,
      manifest: MODULE_MANIFEST_VERSION,
      createRoom: createAvaRoom({ stores, data, now }),
      cancel: (matchupId) => ava.cancelLocked(matchupId),
      now,
      peaceMs: DAY,
      isMatchEnded: async (matchId) => (await stores.store.load(matchId))?.status === 'ended',
      escalateWar: (matchId) =>
        live ? declareAvaWar(live.room, matchId) : Promise.resolve(false),
      settle: (matchupId, side) => ava.settleMatch(matchupId, side),
    });
    expect(await orch.sweep()).toEqual({ raised: 1, cancelled: 0 });
    const session = await stores.sessionStore.byMatchup(ch.id);
    expect(session?.mapId).toBe('ava-2v2-1');
    expect(session?.seats).toEqual({
      'a-head': 'slot_a1',
      'a-mem': 'slot_a2',
      'b-head': 'slot_b1',
      'b-mem': 'slot_b2',
    });
    const matchId = session!.matchId;

    // The loader raises the battle under fixed sides, on its own world clock: the world
    // starts at 0, so the first tick is nowhere near the session cap.
    live = await load(matchId);
    expect(live).not.toBeNull();
    let room = live!.room;
    expect(room.modeId).toBe('team_2v2');
    room.tick();
    expect(room.state.time).toBe(0);
    expect(room.state.match.status).toBe('ongoing');
    const teams = Object.fromEntries(
      Object.entries(room.state.players).map(([id, p]) => [id, p.team]),
    );
    expect(teams).toEqual({ slot_a1: 'A', slot_a2: 'A', slot_b1: 'B', slot_b2: 'B' });

    // Orders during the peace: each human takes a free province.
    for (const [playerId, fleetId, to] of [
      ['slot_a1', 'fleet_a1', 'west'],
      ['slot_a2', 'fleet_a2', 'nexus'],
      ['slot_b1', 'fleet_b1', 'east'],
    ] as const) {
      expect(await room.submitServerAction(playerId, move(playerId, fleetId, to))).toEqual({
        ok: true,
      });
    }
    wall += DAY / 2;
    room.tick();
    expect(room.state.planets.west?.owner).toBe('slot_a1');
    expect(room.state.planets.nexus?.owner).toBe('slot_a2');
    expect(room.state.planets.east?.owner).toBe('slot_b1');

    // A restart: the room comes back from its snapshot with its mode and its own clock,
    // which ran on while the room was down.
    await live!.dispose();
    live = null;
    wall += DAY / 2;
    live = await load(matchId);
    room = live!.room;
    room.tick();
    expect(room.modeId).toBe('team_2v2');
    expect(room.state.time).toBe(DAY);

    // The peace lapses: the war sweep opens the war between the two sides only.
    expect(await orch.sweepWar()).toEqual({ declared: 1 });
    expect(getStance(room.state, 'slot_a1', 'slot_b1')).toBe('war');
    expect(getStance(room.state, 'slot_a2', 'slot_b2')).toBe('war');
    expect(getStance(room.state, 'slot_a1', 'slot_a2')).toBe('alliance');
    expect(getStance(room.state, 'slot_b1', 'slot_b2')).toBe('alliance');

    // The session cap (100 world days) ends the battle by score. The best seat of each
    // side ties, so per-seat rules would call a draw; the side sum decides.
    wall += 98 * DAY;
    room.tick();
    expect(room.state.match.status).toBe('ongoing');
    wall += DAY;
    room.tick();
    const { match } = room.state;
    expect(match.status).toBe('ended');
    expect(match.reason).toBe('timeout');
    expect(match.endedAt).toBe(100 * DAY);
    const total = (id: string): number => match.scores[id]?.total ?? 0;
    expect(total('slot_a1')).toBe(total('slot_b1'));
    expect(total('slot_a1') + total('slot_a2')).toBeGreaterThan(
      total('slot_b1') + total('slot_b2'),
    );
    expect(match.winners).toEqual(['slot_a1', 'slot_a2']);

    // The ended snapshot is the settlement outbox the host drains (`deliverAvaResults`):
    // corp A wins the matchup and its influence.
    // A timeout can be observed before the last snapshot is written.
    expect(rewardSource).not.toHaveBeenCalled();
    await live!.dispose();
    expect(rewardSource).toHaveBeenCalledTimes(1);
    await expect(rewardSource.mock.results[0]!.value).resolves.toBe('ended');
    const pending = await stores.sessionStore.pendingResults!();
    expect(pending).toEqual([{ matchId, matchupId: ch.id, winner: 'slot_a1' }]);
    for (const result of pending) await orch.onMatchEnded(result.matchId, result.winner);
    expect((await stores.resultStore.get(ch.id))?.winnerCorp).toBe(a.corpId);
    // 500 − 100 for the challenge, then the stake back + 100 for a win over an equal
    // (CORP-19)
    expect((await stores.corpStore.getCorp(a.corpId))?.influence).toBe(600);
  });
});

// CORP-8 — a battle larger than 3 на 3 is played on the 20-start map cut in two; the host
// loads it like any battle, under the format's fixed sides.
describe('AvA battle on the 20-start map (CORP-8)', () => {
  it('raises a 4 на 4 and loads it with its sides, the starts out of play neutral', async () => {
    const wall = Date.UTC(2026, 9, 28);
    const now = (): number => wall;
    const stores = await createStores({});
    await stores.challengeStore.createChallenge({
      id: 'mu-4v4',
      challengerCorp: 'cA',
      targetCorp: 'cB',
      format: 4,
      cost: 200,
      status: 'pending',
      createdAt: 1,
      expiresAt: 10,
    });
    await stores.challengeStore.closeChallenge('mu-4v4', 'accepted');
    await stores.challengeStore.closeMatchup('mu-4v4', 'locked');
    for (const [accountId, side] of [
      ['a1', 'challenger'],
      ['a2', 'challenger'],
      ['a3', 'challenger'],
      ['b1', 'target'],
      ['b2', 'target'],
      ['b3', 'target'],
    ] as const) {
      await stores.rosterStore.addEntry({ matchupId: 'mu-4v4', accountId, side, source: 'self', at: 1 }, 4);
    }
    const orch = new AvaOrchestrator({
      challengeStore: stores.challengeStore,
      rosterStore: stores.rosterStore,
      sessionStore: stores.sessionStore,
      data,
      maps: avaMaps.pool,
      retiredMaps: avaMaps.retired,
      manifest: MODULE_MANIFEST_VERSION,
      createRoom: createAvaRoom({ stores, data, now }),
      now,
    });
    expect(await orch.sweep()).toEqual({ raised: 1, cancelled: 0 });
    const session = await stores.sessionStore.byMatchup('mu-4v4');
    expect(session?.mapId).toBe('ffa-20');

    const live = await createMatchLoader({ unversionedTestHost: true, stores, data, now })(session!.matchId);
    const room = live!.room;
    room.tick();
    expect(room.modeId).toBe('team_4v4');
    // Judged by the map's threshold, the one the players' host and the HUD use, not the core's.
    expect(room.victoryRules.scoreLimit).toBe(mapVictoryRules('ffa-20')?.scoreLimit);
    expect(room.state.match.status).toBe('ongoing');
    const seats = Object.values(room.state.players).filter((p) => !p.npc);
    expect(seats.map((p) => p.team).sort()).toEqual(['A', 'A', 'A', 'A', 'B', 'B', 'B', 'B']);
    const owned = Object.values(room.state.planets).filter((p) => p.owner !== null && !room.state.players[p.owner]?.npc);
    expect(owned).toHaveLength(8); // a home a seat; the other twelve starts are neutral
    await live!.dispose();
  });
});

// CORP-5 — a battle deck is locked with the roster (ARS-3), corporation handouts included
// (ARS-6). The live re-read of the personal arsenal before a build (LARS-1) would replace
// that deck, so a battle room is built without the arsenal store.
describe('AvA battle deck stays frozen (CORP-5)', () => {
  class CountingArsenal extends MemoryArsenalStore {
    reads = 0;
    override listOf(accountId: string): ReturnType<MemoryArsenalStore['listOf']> {
      this.reads++;
      return super.listOf(accountId);
    }
  }

  /** Builds a cruiser with a module the seat's frozen deck lacks but the account owns. */
  async function buildPastTheDeck(extras: MatchExtras | null) {
    const seed = createDevMatch(data, { now: () => 1000, time: 1000 });
    const green = seed.state.players.green!;
    // The cruiser also costs microelectronics (CONV-12) and energy (BAL-3): the test is about ownership.
    green.resources = { ...green.resources, microelectronics: 10, energy: 100 };
    green.arsenal = { hulls: ['cruiser'], modules: [] };
    const store = new MemoryMatchStore();
    await store.save(snapshotOf(seed));
    const arsenal = new CountingArsenal();
    for (const [itemId, kind, defId] of [
      ['hull', 'hull', 'cruiser'],
      ['module', 'module', 'targeting_array'],
    ] as const) {
      await arsenal.grant({ itemId, accountId: 'acc-1', kind, defId, form: 'blueprint',
        soulbound: false, origin: 'craft', acquiredAt: 0 });
    }
    const load = createMatchLoader({ unversionedTestHost: true,
      stores: { store, receiptStore: new MemoryReceiptStore() },
      data,
      now: () => 1000,
      arsenalStore: arsenal,
      matchExtras: async () => extras,
    });
    const { room, dispose } = (await load('dev'))!;
    const refused: string[] = [];
    const peer: RoomPeer = {
      send: (raw) => {
        const message = JSON.parse(raw) as { type: string; code?: string };
        if (message.type === 'rejection') refused.push(message.code ?? '');
      },
    };
    room.addPeer('green', peer, undefined, undefined, 'acc-1');
    const build: Action = {
      id: 't:green:1',
      type: 'unit.build',
      playerId: 'green',
      payload: { planetId: 'home_green', unit: 'cruiser', modules: ['targeting_array'] },
      issuedAt: 0,
    };
    await room.receive('green', peer, JSON.stringify({ type: 'action', action: build }));
    const modules = room.state.players.green?.arsenal?.modules;
    await dispose();
    return { refused, reads: arsenal.reads, modules };
  }

  it('a battle room never re-reads the personal arsenal', async () => {
    const { refused, reads, modules } = await buildPastTheDeck({ frozenArsenal: true });
    expect(reads).toBe(0);
    expect(refused).toEqual(['E_NOT_OWNED']);
    expect(modules).toEqual([]);
  });

  it('an ordinary room still picks up a module bought mid-match', async () => {
    const { refused, reads, modules } = await buildPastTheDeck(null);
    expect(reads).toBe(1);
    expect(refused).toEqual([]);
    expect(modules).toEqual(['targeting_array']);
  });
});

it('builds with the deployed personal and corporate copies after restarting an AvA battle', async () => {
  let wall = 1000;
  const now = () => wall;
  const stores = await createStores({});
  const matchupId = 'mu-fitted';
  await stores.challengeStore.createChallenge({
    id: matchupId, challengerCorp: 'corp-a', targetCorp: 'corp-b', format: 2,
    cost: 0, status: 'pending', createdAt: 1, expiresAt: 10,
  });
  await stores.challengeStore.closeChallenge(matchupId, 'accepted');
  for (const [accountId, side] of [['pilot', 'challenger'], ['opponent', 'target']] as const)
    await stores.rosterStore.addEntry({ matchupId, accountId, side, source: 'self', at: 1 }, 2);

  const items = stores.arsenalStore;
  for (const accountId of ['pilot', 'opponent']) await items.grant({
    accountId, itemId: accountId + '-hull', defId: 'cruiser', kind: 'hull', form: 'blueprint',
    origin: 'starter', soulbound: true, acquiredAt: 0,
  });
  for (const [accountId, defId, grade, rarity] of [
    ['pilot', 'targeting_array', 2, 'unique'], ['corp-a', 'targeting_array', 2, 'mythic'],
    ['pilot', 'shield_booster', 3, 'unique'], ['corp-a', 'shield_booster', 1, 'legendary'],
    ['corp-a', 'cargo_bay', 1, 'unique'],
  ] as const) {
    const itemId = accountId + '-' + defId;
    await items.grant({ accountId, itemId, kind: 'module', form: 'instance', defId, grade,
      rarity, origin: 'craft', soulbound: false, acquiredAt: 0 });
    if (accountId === 'corp-a')
      await stores.corpRentStore.rent({ corpId: accountId, accountId: 'pilot', itemId, matchupId, rentedAt: 1 });
  }
  await stores.challengeStore.closeMatchup(matchupId, 'locked');
  const corp = new CorpArsenalService({ corpStore: stores.corpStore, arsenalStore: items,
    rentStore: stores.corpRentStore, rosterStore: stores.rosterStore, challengeStore: stores.challengeStore, now });
  const maps = structuredClone(avaMaps.retired);
  for (const map of maps) for (const slot of Object.values(map.slots)) Object.assign(slot.resources, { microelectronics: 100, energy: 100 });
  const orch = new AvaOrchestrator({
    ...stores, data, maps, manifest: MODULE_MANIFEST_VERSION, now,
    createRoom: createAvaRoom({ stores, data, now }),
    arsenalOf: async id => arsenalSnapshotOf(await items.listOf(id)),
    corpRentalOf: (accountId, match) => corp.rentedArsenalOf(accountId, match),
  });
  // Crash after the first world was saved but before it was linked to the matchup.
  const link = vi.spyOn(stores.sessionStore, 'create').mockRejectedValueOnce(new Error('interrupted'));
  await expect(orch.sweep()).rejects.toThrow('interrupted');
  link.mockRestore();
  for (const loan of await stores.corpRentStore.activeForMatchup(matchupId))
    await stores.corpRentStore.closeRent(matchupId, loan.itemId);
  expect(await orch.sweep()).toEqual({ raised: 1, cancelled: 0 });
  const session = (await stores.sessionStore.byMatchup(matchupId))!;
  const seat = session.seats.pilot!, foe = session.seats.opponent!;
  const load = createMatchLoader({ unversionedTestHost: true, stores, data, now, arsenalStore: items,
    matchExtras: async () => ({ frozenArsenal: true }) });
  let live = (await load(session.matchId))!;
  const stars = { targeting_array: 2, shield_booster: 3, cargo_bay: 1 };
  const rarity = { targeting_array: 'mythic', shield_booster: 'unique', cargo_bay: 'unique' };
  const modules = Object.keys(stars).sort();
  const deck = { hulls: ['cruiser'], modules, stars, rarity };
  expect(live.room.state.players[seat]!.arsenal).toEqual(deck);
  expect(live.room.state.players[foe]!.arsenal?.modules).toEqual([]);
  expect(arsenalSnapshotOf(await items.listOf('pilot')).modules).not.toContain('cargo_bay');
  await live.dispose();
  live = (await load(session.matchId))!;
  try {
    expect(live.room.state.players[seat]!.arsenal).toEqual(deck);
    const home = Object.values(live.room.state.planets).find(p => p.owner === seat)!;
    const rejected: string[] = [];
    const peer: RoomPeer = { send: raw => {
      const m = JSON.parse(raw);
      if (m.type === 'rejection') rejected.push(m.code);
    } };
    live.room.addPeer(seat, peer, undefined, undefined, 'pilot');
    const order: Action = { id: 'build-loans', type: 'unit.build', playerId: seat, issuedAt: 0,
      payload: { planetId: home.id, unit: 'cruiser', modules } };
    await live.room.receive(seat, peer, JSON.stringify({ type: 'action', action: order }));
    expect(rejected).toEqual([]);
    const done = live.room.state.scheduled.find(e => e.type === 'construction.complete');
    expect(done?.payload).toMatchObject({ moduleSnapshot: { stars, rarity } });
    await live.dispose();
    live = (await load(session.matchId))!;
    wall += done!.at + 1;
    live.room.tick();
    const produced = Object.values(live.room.state.fleets).filter(fleet => fleet.owner === seat)
      .flatMap(fleet => fleet.units).find(unit => unit.unit === 'cruiser' && unit.modules?.includes('cargo_bay'));
    expect(produced).toMatchObject({ modules, moduleStars: stars, moduleRarity: rarity });
  } finally { await live.dispose(); }
});
