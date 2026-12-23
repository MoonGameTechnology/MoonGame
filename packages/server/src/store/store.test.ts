import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import type { NewsAnnouncement } from '@void/protocol';
import { createInitialState, type GameState } from '@void/shared-core';
import {
  MemoryAccountStore,
  MemoryAnnouncementStore,
  MemoryArsenalStore,
  MemoryCommanderStore,
  MemoryUserStore,
  MemoryAvaChallengeStore,
  MemoryAvaFeedStore,
  MemoryAvaResultStore,
  MemoryAvaRosterStore,
  MemoryAvaSessionStore,
  MemoryCorpRentStore,
  MemoryCorpStore,
  MemoryDropStore,
  MemoryMatchStore,
  MemoryMedalStore,
  MemoryReceiptStore,
} from './memory';
import {
  PostgresAccountStore,
  PostgresAnnouncementStore,
  PostgresArsenalStore,
  PostgresCommanderStore,
  PostgresUserStore,
  PostgresAvaChallengeStore,
  PostgresAvaFeedStore,
  PostgresAvaResultStore,
  PostgresAvaRosterStore,
  PostgresAvaSessionStore,
  PostgresCorpRentStore,
  PostgresCorpStore,
  PostgresDropStore,
  PostgresMatchStore,
  PostgresMedalStore,
  PostgresReceiptStore,
  migrate,
} from './postgres';
import { AVA_FEED_KINDS, isAvaFeedEntry } from './types';
import { SYSTEM_BOT_NICKNAMES } from '../botNicknames';
import { PostgresArchiveCatalog } from '../matchArchiveCatalog';
import { archiveMetadataOf, archiveStateBytes } from '../matchArchiveMetadata';
import { loadMetaEconomyCatalog } from '../metaEconomyCatalog';
import { loadShippedData } from '../scenario';
import type {
  AccountStore,
  AnnouncementStore,
  ArsenalStore,
  CommanderStore,
  CorpRentStore,
  DropStore,
  OwnedArsenalItem,
  UserStore,
  AvaBattleReport,
  AvaChallenge,
  AvaChallengeStore,
  AvaFeedEntry,
  AvaFeedStore,
  AvaResultStore,
  AvaRosterEntry,
  AvaRosterStore,
  AvaSessionStore,
  AvaSide,
  CorpStore,
  FeedEntry,
  MatchSnapshot,
  MatchStore,
  MedalStore,
  ReceiptStore,
} from './types';

function state(seed = 'store'): GameState {
  return createInitialState({ seed, version: { data: 't', manifest: 't' } });
}
function snap(matchId: string, seq: number, s: GameState): MatchSnapshot {
  return { matchId, dataVersion: 't', seq, status: 'ongoing', state: s };
}

// Shared behaviour run against BOTH adapters, so memory and Postgres agree.
// `uniq` decouples runs on the shared Postgres tables (ids must not collide).
function matchStoreContract(name: string, make: () => MatchStore, uniq: (p: string) => string): void {
  describe(`MatchStore — ${name}`, () => {
    it('keeps roster bot consent immutable through later saves', async () => {
      const store = make();
      const withBots = uniq('with-bots'), withoutBots = uniq('without-bots');
      await store.save({ ...snap(withBots, 1, state()), rosterBots: true });
      await store.save(snap(withoutBots, 1, state()));
      await store.save(snap(withBots, 2, state()));
      await store.save({ ...snap(withoutBots, 2, state()), rosterBots: true });
      expect((await store.load(withBots))?.rosterBots).toBe(true);
      expect((await store.load(withoutBots))?.rosterBots).toBeUndefined();
    });

    it('keeps tournament consent pinned at creation through saves and isolates private matches', async () => {
      const store = make();
      const cup = uniq('press-cup'), closed = uniq('press-closed');
      await store.save({ ...snap(cup, 1, state()), name: 'Final', allowPress: true });
      await store.save(snap(closed, 1, state()));
      await store.save(snap(cup, 2, state()));
      await store.save({ ...snap(closed, 2, state()), allowPress: true });
      expect(await store.pressMatchListings!(closed)).toEqual([]);
      expect(await store.pressMatchListings!(cup)).toEqual([{ matchId: cup, name: 'Final' }]);
      expect((await store.load(cup))?.allowPress).toBe(true);
      await store.save({ ...snap(cup, 3, state()), status: 'ended', endedAt: Date.now() });
      expect(await store.pressMatchListings!()).not.toContainEqual({ matchId: cup, name: 'Final' });
      expect(await store.pressMatchListings!(cup)).toHaveLength(1);
    });
    it('keeps the name and counts only the creator’s ongoing matches across concurrent saves', async () => {
      const store = make(), owner = uniq('creator');
      const first = snap(uniq('named-match'), 1, state());
      await store.save({ ...first, name: 'Орбита 7', creatorAccountId: owner });
      await store.save({ ...first, seq: 2 });
      expect(await store.load(first.matchId)).toMatchObject({ name: 'Орбита 7', creatorAccountId: owner });
      expect(await store.ongoingMatchListings!()).toContainEqual({ matchId: first.matchId, name: 'Орбита 7' });
      const results = await Promise.allSettled(['fleet-a', 'fleet-b'].map(key =>
        store.save({ ...snap(uniq(key), 1, state()), creatorAccountId: owner })));
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      expect(results.find(result => result.status === 'rejected')).toMatchObject({ reason: new Error('E_MATCH_QUOTA') });
      await store.save({ ...snap(uniq('other-host'), 1, state()), creatorAccountId: uniq('other') });
      await store.save({ ...first, seq: 3, status: 'ended' });
      expect(await store.archiveMetadata!([first.matchId], 0)).toMatchObject([{ name: 'Орбита 7' }]);
      expect(await store.ongoingMatchIds(owner)).toHaveLength(1);
      await store.save({ ...snap(uniq('replacement'), 1, state()), creatorAccountId: owner });
      expect(await store.ongoingMatchIds(owner)).toHaveLength(2);
    });

    it('keeps observer-specific faction contacts across partial saves and archive reads', async () => {
      const store = make();
      const first = snap(uniq('faction-contacts'), 1, state());
      await store.save({ ...first, sessionFactions: { first: 'crimson' } });
      await store.save({ ...first, seq: 2, sessionFactions: { second: 'azure' } });
      await store.save({ ...first, seq: 3, status: 'ended' });
      const expected = { first: 'crimson', second: 'azure' };
      expect((await store.load(first.matchId))?.sessionFactions).toEqual(expected);
      expect((await store.loadArchive!(first.matchId, 0, 1_000_000))?.sessionFactions).toEqual(expected);
    });
    it('retains legacy political sightings across partial saves, including an observed unclaimed province', async () => {
      const store = make(), first = snap(uniq('political-map'), 1, state());
      await store.save({ ...first, sessionProvinceOwners: { one: { A: { owner: 'p2', at: 10 } } } });
      await store.save({ ...first, seq: 2, sessionProvinceOwners: { two: { A: { owner: null, at: 20 } } } });
      await store.save({ ...first, seq: 3, status: 'ended' });
      const expected = { one: { A: { owner: 'p2', at: 10 } }, two: { A: { owner: null, at: 20 } } };
      expect((await store.load(first.matchId))?.sessionProvinceOwners).toEqual(expected);
      expect((await store.loadArchive!(first.matchId, 0, 1_000_000))?.sessionProvinceOwners).toEqual(expected);
    });
    it('keeps the first authenticated rules pin and rejects conflicting version or engine updates', async () => {
      const store = make();
      const matchId = uniq('immutable-rules');
      const id = 'a'.repeat(64);
      const version = { data: 't', dataHash: 'c'.repeat(14), manifest: `ruleset:${id}` };
      const pin = { id, version, config: { timeScale: 1 }, signature: 'd'.repeat(64) };
      const world = { ...state(), version };
      const first = { ...snap(matchId, 1, world), ruleset: pin };
      await store.save(first);
      expect(await store.hasPinnedMatches?.()).toBe(true);
      await store.save(snap(matchId, 2, world));
      expect((await store.load(matchId))!.ruleset).toEqual(pin);
      const otherId = 'b'.repeat(64);
      const otherVersion = { ...version, manifest: `ruleset:${otherId}` };
      await expect(Promise.resolve().then(() => store.save({ ...first, seq: 3,
        state: { ...world, version: otherVersion }, ruleset: { ...pin, id: otherId, version: otherVersion } })))
        .rejects.toThrow('E_RULESET_PIN_CONFLICT');
      await expect(Promise.resolve().then(() => store.save(snap(matchId, 3, { ...world, version: { ...version, manifest: '104' } }))))
        .rejects.toThrow('E_RULESET_PIN_CONFLICT');
      expect((await store.load(matchId))!.seq).toBe(2);
    });

    it('retains final reward evidence and policy through reloads and refuses stale overwrites', async () => {
      const store = make();
      const matchId = uniq('final-rewards');
      const progress: NonNullable<MatchSnapshot['matchRewardProgress']> = {
        policy: loadMetaEconomyCatalog(loadShippedData()).finalMatch!,
        players: { tenure: { accountId: 'fighter', claimedAt: 0, startedAt: 0, orders: 12,
          lastOrderAt: 900, endedAt: 1000, eliminated: true, peakScore: 601,
          kills: 37, battles: ['defense'], veteranPoints: 0 } },
      };
      await store.save({ ...snap(matchId, 10, state()), matchRewardProgress: progress });
      expect((await store.load(matchId))?.matchRewardProgress).toEqual(progress);
      const stale = structuredClone(progress); stale.players.tenure!.kills = 999;
      await store.save({ ...snap(matchId, 9, state()), matchRewardProgress: stale });
      expect((await store.load(matchId))?.matchRewardProgress).toEqual(progress);
      await store.save(snap(matchId, 11, state())); // a legacy metadata writer must not erase evidence
      expect((await store.load(matchId))?.matchRewardProgress).toEqual(progress);
    });
    it('round-trips a snapshot byte-for-byte', async () => {
      const store = make();
      const s = state();
      s.time = 4242;
      const clock = { wallTime: 10000, gameTime: 4242, timeScale: 24, running: true };
      await store.save({ ...snap(uniq('m1'), 5, s), clock });
      const loaded = await store.load(uniq('m1'));
      expect(loaded?.seq).toBe(5);
      expect(loaded?.state.time).toBe(4242);
      expect(loaded?.clock).toEqual(clock);
      expect(loaded?.state).toEqual(s);
    });

    it('returns null for an unknown match', async () => {
      expect(await make().load(uniq('nope'))).toBeNull();
    });

    it('retains first real finish across repeated/stale saves and catalogs only recent archives', async () => {
      const store = make();
      const id = uniq('archive-dates');
      const createdAt = 1_800_000_000_000;
      const endedAt = createdAt + 1000;
      const s = state();
      s.match.status = 'ended';
      const ended: MatchSnapshot = { ...snap(id, 2, s), status: 'ended', createdAt, endedAt };
      await store.save(ended);
      await store.save({ ...ended, seq: 3, createdAt: createdAt + 99999, endedAt: endedAt + 99999 });
      await store.save({ ...ended, seq: 1, createdAt: 0, endedAt: 0 });
      expect(await store.load(id)).toMatchObject({ seq: 3, createdAt, endedAt });
      expect(await store.endedMatchIds!(endedAt - 1)).toContain(id);
      expect(await store.endedMatchIds!(endedAt)).not.toContain(id);
      expect(await store.ongoingMatchIds()).not.toContain(id);
    });

    it('keeps the first deployment when a matchup is raised again at the same sequence', async () => {
      const store = make();
      const matchId = uniq('deck');
      const original = snap(matchId, 0, withTime(state(), 7));
      await store.save(original, 'if-absent');
      await Promise.all([10, 11].map(time => store.save(snap(matchId, 0, withTime(state(), time)), 'if-absent')));
      expect((await store.load(matchId))?.state.time).toBe(7);
      await store.save(snap(matchId, 1, withTime(state(), 12)));
      expect((await store.load(matchId))?.state.time).toBe(12);
    });

    it('is optimistic by seq — an older save never clobbers a newer one', async () => {
      const store = make();
      await store.save(snap(uniq('m2'), 10, withTime(state(), 1000)));
      await store.save(snap(uniq('m2'), 3, withTime(state(), 7))); // stale, lower seq
      const loaded = await store.load(uniq('m2'));
      expect(loaded?.seq).toBe(10);
      expect(loaded?.state.time).toBe(1000);
    });

    it('loads only recent ended worlds within the byte budget and catalogs metadata separately', async () => {
      const store = make();
      const id = uniq('bounded-archive');
      const s = state();
      s.match.status = 'ended';
      const endedAt = 1_800_000_001_000;
      const snapshot: MatchSnapshot = { ...snap(id, 1, s), status: 'ended', createdAt: endedAt - 1000, endedAt };
      await store.save(snapshot);
      const bytes = archiveStateBytes(s);
      expect(await store.loadArchive!(id, endedAt - 1, bytes)).toMatchObject(snapshot);
      expect(await store.loadArchive!(id, endedAt - 1, bytes - 1)).toBeNull();
      expect(await store.loadArchive!(id, endedAt, bytes)).toBeNull();
      const live = uniq('bounded-live');
      await store.save(snap(live, 1, state()));
      expect(await store.loadArchive!(live, endedAt - 1, bytes)).toBeNull();
      expect(await store.archiveMetadata!([id, live], endedAt - 1)).toEqual([
        { ...archiveMetadataOf(snapshot), matchId: id, createdAt: endedAt - 1000, endedAt, seated: 0 },
      ]);
      expect(await store.archiveMetadata!([id], endedAt)).toEqual([]);
    });

    it('lists ONGOING matches only (the open-matches feed read)', async () => {
      const store = make();
      await store.save(snap(uniq('m-live'), 1, state()));
      await store.save({ ...snap(uniq('m-done'), 1, state()), status: 'ended' });
      const ids = await store.ongoingMatchIds();
      expect(ids).toContain(uniq('m-live'));
      expect(ids).not.toContain(uniq('m-done'));
    });

    it('ping reports the backing store reachable (the /ready probe)', async () => {
      expect(await make().ping?.()).toBe(true);
    });
  });
}

function accountStoreContract(name: string, make: () => AccountStore, uniq: (p: string) => string): void {
  describe(`AccountStore — ${name}`, () => {
    const seats = ['p1', 'p2'] as const;

    it('persists personal archive choices across reads, reconnect and adapter recreation', async () => {
      const store = make(), room = uniq('personal-archive');
      expect(await store.setMatchArchived(room, 'alice', true)).toBe(false);
      await store.resolveSeat(room, 'alice', seats);
      await store.resolveSeat(room, 'bob', seats);
      expect(await store.setMatchArchived(room, 'alice', true)).toBe(true);
      expect(await store.setMatchArchived(room, 'alice', true)).toBe(true);
      await store.resolveSeat(room, 'alice', seats);
      const reopened = name === 'postgres' ? make() : store;
      expect(await reopened.archivedMatches('alice', [room])).toContain(room);
      expect(await reopened.archivedMatches('bob', [room])).not.toContain(room);
      await reopened.setMatchArchived(room, 'alice', false);
      expect(await store.archivedMatches('alice', [room])).not.toContain(room);
      await reopened.setMatchArchived(room, 'alice', true);
      await store.releaseSeat(room, 'alice');
      await store.resolveSeat(room, 'alice', seats);
      expect(await store.archivedMatches('alice', [room])).not.toContain(room);
    });

    it('assigns a free seat and returns the SAME one on return', async () => {
      const store = make();
      const first = await store.resolveSeat(uniq('r1'), 'alice', seats);
      expect(first).toEqual({ playerId: 'p1', isNew: true });
      const again = await store.resolveSeat(uniq('r1'), 'alice', seats);
      expect(again).toEqual({ playerId: 'p1', isNew: false }); // resumes her side
    });

    it('gives a different nick the other seat, then rejects a full room', async () => {
      const store = make();
      expect((await store.resolveSeat(uniq('r2'), 'alice', seats))?.playerId).toBe('p1');
      expect((await store.resolveSeat(uniq('r2'), 'bob', seats))?.playerId).toBe('p2');
      expect(await store.resolveSeat(uniq('r2'), 'carol', seats)).toBeNull(); // full
      // but an already-seated nick still resolves even when "full"
      expect((await store.resolveSeat(uniq('r2'), 'bob', seats))?.playerId).toBe('p2');
    });

    it('seat ticket (REL-5): first bind wins, later binds return the winner', async () => {
      const store = make();
      await store.resolveSeat(uniq('r3'), 'alice', seats);
      expect(await store.seatTicket(uniq('r3'), 'alice')).toBeNull(); // nothing bound yet
      expect(await store.bindSeatTicket(uniq('r3'), 'alice', 'hash-A')).toBe('hash-A'); // we won
      expect(await store.bindSeatTicket(uniq('r3'), 'alice', 'hash-B')).toBe('hash-A'); // lost → winner
      expect(await store.seatTicket(uniq('r3'), 'alice')).toBe('hash-A');
      // tickets are seat-scoped: another nick / another room are independent
      await store.resolveSeat(uniq('r3'), 'bob', seats);
      expect(await store.seatTicket(uniq('r3'), 'bob')).toBeNull();
      expect(await store.bindSeatTicket(uniq('r4'), 'alice', 'x')).toBeNull(); // no seat there
    });

    it('resetSeatTicket (NETA2-10) clears a bound ticket so the seat re-mints fresh', async () => {
      const store = make();
      await store.resolveSeat(uniq('r6'), 'alice', seats);
      await store.bindSeatTicket(uniq('r6'), 'alice', 'hash-lost');
      expect(await store.seatTicket(uniq('r6'), 'alice')).toBe('hash-lost');
      await store.resetSeatTicket(uniq('r6'), 'alice');
      expect(await store.seatTicket(uniq('r6'), 'alice')).toBeNull(); // unbound again
      // the seat itself (nick → playerId) is untouched — only the ticket is cleared
      expect((await store.resolveSeat(uniq('r6'), 'alice', seats))?.playerId).toBe('p1');
      // next bind wins fresh, as if it were the seat's first-ever ticket
      expect(await store.bindSeatTicket(uniq('r6'), 'alice', 'hash-new')).toBe('hash-new');
      // idempotent: resetting an unbound/nonexistent (room, nick) is a harmless no-op
      await store.resetSeatTicket(uniq('r6'), 'bob');
      await store.resetSeatTicket(uniq('r7'), 'nobody');
    });

    it('releaseSeat (ADM-1) frees the chair with its ticket, and says which one', async () => {
      const store = make();
      await store.resolveSeat(uniq('r8'), 'alice', seats);
      await store.bindSeatTicket(uniq('r8'), 'alice', 'hash-A');
      expect(await store.releaseSeat(uniq('r8'), 'alice')).toBe('p1'); // назвало снятое место
      expect(await store.seatOf(uniq('r8'), 'alice')).toBeNull();
      expect(await store.occupiedSeats(uniq('r8'))).toBe(0);
      // Билет ушёл вместе с местом: следующий в этом кресле связывает свой, а не
      // упирается в чужой хэш («первый связавший выигрывает»).
      expect(await store.seatTicket(uniq('r8'), 'alice')).toBeNull();
      expect((await store.resolveSeat(uniq('r8'), 'bob', seats))?.playerId).toBe('p1');
      expect(await store.bindSeatTicket(uniq('r8'), 'bob', 'hash-B')).toBe('hash-B');
    });

    it('releaseSeat отличает снятого от отсутствующего — состав администратора мог устареть', async () => {
      const store = make();
      await store.resolveSeat(uniq('r9'), 'alice', seats);
      expect(await store.releaseSeat(uniq('r9'), 'alice')).toBe('p1');
      expect(await store.releaseSeat(uniq('r9'), 'alice')).toBeNull(); // повтор — идемпотентно
      expect(await store.releaseSeat(uniq('r9'), 'nobody')).toBeNull();
      expect(await store.releaseSeat(uniq('r10'), 'alice')).toBeNull(); // и комнаты такой нет
    });

    it('seatedNicks lists every claimed (playerId, nick) — the match-end credit read', async () => {
      const store = make();
      expect(await store.seatedNicks(uniq('r5'))).toEqual([]);
      await store.resolveSeat(uniq('r5'), 'alice', seats);
      await store.resolveSeat(uniq('r5'), 'bob', seats);
      const seated = await store.seatedNicks(uniq('r5'));
      expect(new Set(seated)).toEqual(
        new Set([
          { playerId: 'p1', nick: 'alice' },
          { playerId: 'p2', nick: 'bob' },
        ]),
      );
    });
  });
}

function commanderStoreContract(
  name: string,
  make: () => CommanderStore,
  uniq: (p: string) => string,
): void {
  describe(`CommanderStore — ${name}`, () => {
    it('credits a finished match once and accumulates XP per account', async () => {
      const store = make();
      const [a, b] = [uniq('acc-a'), uniq('acc-b')];
      expect(await store.xpOf(a)).toBe(0); // never played
      const first = await store.creditMatch(uniq('m1'), [
        { accountId: a, xp: 200 },
        { accountId: b, xp: 40 },
      ]);
      expect(first).toBe(true);
      expect(await store.xpOf(a)).toBe(200);
      expect(await store.xpOf(b)).toBe(40);
      // a SECOND match adds to the running lifetime total
      expect(await store.creditMatch(uniq('m2'), [{ accountId: a, xp: 140 }])).toBe(true);
      expect(await store.xpOf(a)).toBe(340);
    });

    it('is idempotent per matchId — a re-observed end never double-pays', async () => {
      const store = make();
      const a = uniq('acc-c');
      expect(await store.creditMatch(uniq('mx'), [{ accountId: a, xp: 100 }])).toBe(true);
      // a server restart re-observes the same ended match → the marker refuses it
      expect(await store.creditMatch(uniq('mx'), [{ accountId: a, xp: 100 }])).toBe(false);
      expect(await store.xpOf(a)).toBe(100); // NOT 200
    });

    it('skips non-positive rows (a defeated participant with 0 XP earns nothing)', async () => {
      const store = make();
      const a = uniq('acc-d');
      expect(await store.creditMatch(uniq('mz'), [{ accountId: a, xp: 0 }])).toBe(true);
      expect(await store.xpOf(a)).toBe(0);
    });

    // RANK-1. Постгресный прогон идёт по ОБЩЕЙ таблице (чужие аккаунты из соседних
    // тестов там же), поэтому утверждения относительные: порядок и соотношения мест,
    // а не абсолютные номера.
    //
    // TEST-4. Очки берутся ОТ ЧАСОВ, а не константой. Раньше здесь стояли 1_000_001…3,
    // одни и те же в каждом прогоне: строки копились в общей таблице, и после полутора
    // десятков прогонов подряд собственные три аккаунта переставали помещаться в окно
    // `topXp(50)` — тест падал на живой базе разработчика и выглядел как регрессия в
    // чужом диффе (ловил дважды за одну сессию, оба раза лечил `truncate`).
    // Монотонная база делает этот прогон заведомо верхушкой доски, сколько бы прогонов
    // ни накопилось до него. `xp` — bigint, миллисекунды в него влезают с запасом.
    it('topXp returns the board in descending order, capped by the limit', async () => {
      const store = make();
      const [hi, mid, lo] = [uniq('bd-hi'), uniq('bd-mid'), uniq('bd-lo')];
      const base = Date.now();
      await store.creditMatch(uniq('bm'), [
        { accountId: lo, xp: base + 1 },
        { accountId: hi, xp: base + 3 },
        { accountId: mid, xp: base + 2 },
      ]);
      const top = await store.topXp(50);
      // Страница отсортирована по убыванию — это и есть контракт.
      for (let i = 1; i < top.length; i += 1)
        expect(top[i - 1]!.xp).toBeGreaterThanOrEqual(top[i]!.xp);
      // …а мои три идут в правильном относительном порядке (таблица общая: у
      // постгресного прогона в ней живут аккаунты соседних тестов).
      const at = (id: string): number => top.findIndex((r) => r.accountId === id);
      expect(at(hi)).toBeGreaterThanOrEqual(0);
      expect(at(hi)).toBeLessThan(at(mid));
      expect(at(mid)).toBeLessThan(at(lo));
      expect(await store.topXp(1)).toHaveLength(1);
      expect(await store.topXp(0)).toEqual([]);
    });

    it('standingOf shares a rank between ties and puts a bigger score strictly above', async () => {
      const store = make();
      const [big, t1, t2] = [uniq('st-big'), uniq('st-a'), uniq('st-b')];
      await store.creditMatch(uniq('sm'), [
        { accountId: big, xp: 2_000_002 },
        { accountId: t1, xp: 2_000_001 },
        { accountId: t2, xp: 2_000_001 },
      ]);
      const [a, b, top] = [
        await store.standingOf(t1),
        await store.standingOf(t2),
        await store.standingOf(big),
      ];
      expect(a.rank).toBe(b.rank); // равные очки — ОДНО место
      expect(a.xp).toBe(2_000_001);
      expect(top.rank!).toBeLessThan(a.rank!); // строго выше по очкам — строго выше местом
      expect(a.total).toBeGreaterThanOrEqual(3);
    });

    it('standingOf: an account that never finished a match has NO place, not the last one', async () => {
      const store = make();
      const stranger = await store.standingOf(uniq('st-none'));
      expect(stranger.rank).toBeNull();
      expect(stranger.xp).toBe(0);
    });
  });
}

function withTime(s: GameState, t: number): GameState {
  s.time = t;
  return s;
}

function receiptStoreContract(name: string, make: () => ReceiptStore, uniq: (p: string) => string): void {
  describe(`ReceiptStore — ${name}`, () => {
    it('saves + loads receipts; a re-save of the same action is a no-op (first wins)', async () => {
      const store = make();
      const m = uniq('m');
      await store.save(m, { actionId: 'a1', playerId: 'p1', seq: 1, ok: true });
      await store.save(m, { actionId: 'a2', playerId: 'p2', seq: 2, ok: false, code: 'E_X' });
      await store.save(m, { actionId: 'a1', playerId: 'p1', seq: 9, ok: true }); // dup → ignored
      const all = await store.loadAll(m);
      expect(all).toHaveLength(2);
      expect(all.find((r) => r.actionId === 'a1')).toMatchObject({ seq: 1, ok: true });
      expect(all.find((r) => r.actionId === 'a2')).toMatchObject({ ok: false, code: 'E_X' });
    });

    it('scopes receipts by match', async () => {
      const store = make();
      await store.save(uniq('rm1'), { actionId: 'a', playerId: 'p1', seq: 1, ok: true });
      expect(await store.loadAll(uniq('rm2'))).toHaveLength(0);
    });
  });
}

/** SE-1.x — login+password accounts, run against BOTH adapters. */
function userStoreContract(name: string, make: () => UserStore, uniq: (p: string) => string): void {
  describe(`UserStore — ${name}`, () => {
    it('stores the advertising decision and rejects a write after its session was revoked', async () => {
      const store = make();
      const login = uniq('ad_consent');
      const created = await store.createUser(login, 'test-hash');
      if (!created.ok || !store.setWebAdConsent || !store.webAdConsent) throw new Error('test setup failed');
      const account = await store.findById(created.userId);
      if (!account) throw new Error('account missing');
      const consent = { revision: 'test-edition', granted: true, changedAt: '2026-12-12T00:00:00.000Z' };
      expect(await store.webAdConsent(created.userId)).toBeNull();
      expect(await store.setWebAdConsent(account, consent)).toBe(true);
      expect(await store.webAdConsent(created.userId)).toEqual(consent);
      const stale = { ...account };
      await store.revokeSessions(created.userId);
      const withdrawn = { ...consent, granted: false };
      expect(await store.setWebAdConsent(stale, withdrawn)).toBe(false);
      const active = await store.findById(created.userId);
      if (!active) throw new Error('account missing after revocation');
      expect(await store.setWebAdConsent(active, withdrawn)).toBe(true);
      expect(await store.webAdConsent(created.userId)).toEqual(withdrawn);
    });
    it('stores the exact registration receipt without assigning one to an older account', async () => {
      const store = make();
      const login = uniq('terms-owner');
      const receipt = { revision: '1.0', sha256: 'a'.repeat(64), acceptedAt: '2026-11-22T00:00:00.000Z' };
      const created = await store.createUser(login, 'hash', undefined, receipt);
      expect(created.ok).toBe(true);
      expect((await store.findUser(login))?.termsAcceptance).toEqual(receipt);
      await store.createUser(login, 'other-hash', undefined, { ...receipt, revision: '2' });
      expect((await store.findUser(login))?.termsAcceptance).toEqual(receipt);
      const older = uniq('earlier');
      await store.createUser(older, 'hash');
      expect((await store.findUser(older))?.termsAcceptance).toBeUndefined();
    });

    it('reserves permanent bot handles in any case even before the roster is seeded', async () => {
      const store = make();
      for (const login of SYSTEM_BOT_NICKNAMES) {
        for (const spelling of [login, login.toUpperCase()]) {
          expect(await store.createUser(spelling, 'cannot-be-a-human-password')).toEqual({
            ok: false,
            code: 'E_LOGIN_TAKEN',
          });
        }
      }
    });

    it('persists a new revocation nonce without changing credentials or another account', async () => {
      const store = make();
      const created = await store.createUser(uniq('logout-owner'), 'unchanged');
      const other = await store.createUser(uniq('logout-other'), 'other');
      if (!created.ok || !other.ok) throw new Error('fixture');
      await store.revokeSessions(created.userId);
      const first = (await store.findById(created.userId))?.sessionNonce;
      expect(first).toBeTruthy();
      await store.revokeSessions(created.userId);
      expect((await make().findById(created.userId))?.sessionNonce ?? (await store.findById(created.userId))?.sessionNonce).not.toBe(first);
      expect((await store.findById(created.userId))?.passHash).toBe('unchanged');
      expect((await store.findById(other.userId))?.sessionNonce).toBeUndefined();
    });

    it('atomically consumes the expected password hash once', async () => {
      const store = make();
      const created = await store.createUser(uniq('reset-race'), 'old');
      if (!created.ok) throw new Error('expected account');
      const results = await Promise.all(['a', 'b', 'c'].map((hash) =>
        store.setPasswordIfCurrent(created.userId, 'old', hash)));
      expect(results.filter(Boolean)).toHaveLength(1);
      expect((await store.findById(created.userId))?.passHash).toBe(['a', 'b', 'c'][results.indexOf(true)]);
      expect(await store.setPasswordIfCurrent(uniq('missing'), 'old', 'new')).toBe(false);
    });
    it('guards authenticated password changes against logout, including an empty legacy nonce', async () => {
      const store = make();
      const created = await store.createUser(uniq('change-race'), 'original');
      if (!created.ok) throw new Error('expected account');
      expect(await store.setPasswordIfCurrent(created.userId, 'original', 'first', { nonce: undefined })).toBe(true);
      await store.revokeSessions(created.userId);
      expect(await store.setPasswordIfCurrent(created.userId, 'first', 'stale', { nonce: undefined })).toBe(false);
      const current = await store.findById(created.userId);
      expect(current?.passHash).toBe('first');
      expect(await store.setPasswordIfCurrent(created.userId, 'first', 'second', { nonce: current?.sessionNonce })).toBe(true);
    });

    it('creates an account and finds it case-insensitively', async () => {
      const store = make();
      const login = uniq('Ada');
      const created = await store.createUser(login, 'hash-1');
      if (!created.ok) throw new Error('expected ok');
      expect((await store.findUser(login))?.userId).toBe(created.userId);
      expect((await store.findUser(login.toUpperCase()))?.login).toBe(login);
      expect(await store.findUser(uniq('nobody'))).toBeNull();
    });

    it('a duplicate login in ANY case is E_LOGIN_TAKEN, never an overwrite', async () => {
      const store = make();
      const login = uniq('Bob');
      const first = await store.createUser(login, 'hash-1');
      if (!first.ok) throw new Error('expected ok');
      expect(await store.createUser(login.toUpperCase(), 'hash-2')).toEqual({
        ok: false,
        code: 'E_LOGIN_TAKEN',
      });
      expect((await store.findUser(login))?.passHash).toBe('hash-1'); // untouched
    });

    it('loginsOf resolves a batch and simply omits ids with no account (RANK-1)', async () => {
      const store = make();
      const [one, two] = [uniq('Cid'), uniq('Dot')];
      const a = await store.createUser(one, 'h');
      const b = await store.createUser(two, 'h');
      if (!a.ok || !b.ok) throw new Error('expected ok');
      const got = await store.loginsOf([a.userId, b.userId, uniq('нет-такого-id')]);
      expect(got[a.userId]).toBe(one);
      expect(got[b.userId]).toBe(two);
      expect(Object.keys(got)).toHaveLength(2); // осиротевший id просто отсутствует
      expect(await store.loginsOf([])).toEqual({});
    });
  });
}

/** CORP-0 — shared corp-store behaviour, run against BOTH adapters. `uniq` decouples
 *  runs on the shared Postgres tables (names/accounts must not collide across tests). */
function corpStoreContract(name: string, make: () => CorpStore, uniq: (p: string) => string): void {
  describe(`CorpStore — ${name}`, () => {
    it('persists insignia in detail, browse and readiness; only the current head may change it', async () => {
      const store = make(), head = uniq('identity-head'), officer = uniq('identity-officer');
      const created = await store.createCorp(uniq('Insignia'), head, 'head', 1, 'falcon');
      if (!created.ok) throw Error('fixture');
      const id = created.corpId;
      await store.addMember(id, officer, 'officer', 'officer');
      expect(await store.setEmblem(id, officer, 'wolf', 2)).toEqual({ ok: false, code: 'E_FORBIDDEN' });
      expect(await store.setEmblem(id, uniq('outsider'), 'wolf', 2)).toEqual({ ok: false, code: 'E_FORBIDDEN' });
      expect(await store.getCorp(id)).toMatchObject({ emblemId: 'falcon' });
      expect(await store.setEmblem(id, head, 'phoenix', 3)).toEqual({ ok: true });
      expect(await store.setEmblem(id, head, 'phoenix', 4)).toEqual({ ok: true });
      expect(await store.getCorp(id)).toMatchObject({ emblemId: 'phoenix' });
      expect((await store.listCorps()).find(c => c.corpId === id)).toMatchObject({ emblemId: 'phoenix' });
      await store.setCorpReady(id, 5, [2]);
      expect((await store.listReadyCorps()).find(c => c.corpId === id)).toMatchObject({ emblemId: 'phoenix' });
      expect((await store.auditOf(id)).filter(e => e.action === 'emblem')).toEqual([
        expect.objectContaining({ actor: head, detail: 'phoenix', at: 3 }),
      ]);
      await store.swapHead(id, head, officer);
      expect(await store.setEmblem(id, head, 'dragon', 6)).toEqual({ ok: false, code: 'E_FORBIDDEN' });
      expect(await store.setEmblem(id, officer, 'dragon', 7)).toEqual({ ok: true });
    });

    it('recruitment follows ownership and is available on the public detail only', async () => {
      const store = make();
      const head = uniq('corp-founder'), other = uniq('corp-successor');
      const made = await store.createCorp(uniq('Visitor'), head, 'Head');
      if (!made.ok) throw Error(made.code);
      const id = made.corpId;
      await store.addMember(id, other, 'Next', 'officer');
      const notice = { note: 'Welcome', language: 'en', experience: 'new', from: 13, to: 20 } as const;
      expect(await store.setRecruitment(id, other, notice)).toBe(false);
      expect(await store.setRecruitment(id, head, notice)).toBe(true);
      await store.swapHead(id, head, other);
      expect(await store.setRecruitment(id, head, { ...notice, note: 'Changed' })).toBe(false);
      expect((await store.getCorp(id))?.recruitment).toEqual(notice);
      expect((await store.listCorps()).find(c => c.corpId === id)?.recruitment).toBeUndefined();
      expect(await store.setRecruitment(id, other, { ...notice, note: '' })).toBe(true);
    });

    it('creates a corp with the founder as head; the name is taken case-insensitively', async () => {
      const store = make();
      const corpName = uniq('Void Miners');
      const created = await store.createCorp(corpName, uniq('acc-a'), 'alice');
      if (!created.ok) throw new Error('expected ok');
      expect(await store.getCorp(created.corpId)).toEqual({
        corpId: created.corpId,
        name: corpName,
        influence: 0,
      });
      expect(await store.membershipOf(uniq('acc-a'))).toMatchObject({
        role: 'head',
        login: 'alice',
      });
      const dup = await store.createCorp(corpName.toUpperCase(), uniq('acc-b'), 'bob');
      expect(dup).toEqual({ ok: false, code: 'E_NAME_TAKEN' });
    });

    it('one corp per account: a member (or recruit) cannot found or join another', async () => {
      const store = make();
      const created = await store.createCorp(uniq('First'), uniq('acc-1'), 'alice');
      if (!created.ok) throw new Error('expected ok');
      // the head can't found a second corp
      expect(await store.createCorp(uniq('Second'), uniq('acc-1'), 'alice')).toEqual({
        ok: false,
        code: 'E_IN_CORP',
      });
      // a recruit row blocks a second application the same way
      expect(await store.addMember(created.corpId, uniq('acc-2'), 'bob', 'recruit')).toEqual({
        ok: true,
      });
      expect(await store.addMember(created.corpId, uniq('acc-2'), 'bob', 'member')).toEqual({
        ok: false,
        code: 'E_IN_CORP',
      });
    });

    it('setRole/removeMember mutate only the addressed corp membership', async () => {
      const store = make();
      const created = await store.createCorp(uniq('Movers'), uniq('acc-h'), 'head');
      if (!created.ok) throw new Error('expected ok');
      await store.addMember(created.corpId, uniq('acc-m'), 'mira', 'recruit');
      await store.setRole(created.corpId, uniq('acc-m'), 'member');
      expect(await store.membershipOf(uniq('acc-m'))).toMatchObject({ role: 'member' });
      await store.setRole('someone-elses-corp', uniq('acc-m'), 'officer'); // wrong corp → no-op
      expect(await store.membershipOf(uniq('acc-m'))).toMatchObject({ role: 'member' });
      await store.removeMember(created.corpId, uniq('acc-m'));
      expect(await store.membershipOf(uniq('acc-m'))).toBeNull();
    });

    it('swapHead atomically demotes the head to officer and promotes the target', async () => {
      const store = make();
      const created = await store.createCorp(uniq('Handover'), uniq('acc-old'), 'old');
      if (!created.ok) throw new Error('expected ok');
      await store.addMember(created.corpId, uniq('acc-new'), 'new', 'member');
      await store.swapHead(created.corpId, uniq('acc-old'), uniq('acc-new'));
      expect(await store.membershipOf(uniq('acc-old'))).toMatchObject({ role: 'officer' });
      expect(await store.membershipOf(uniq('acc-new'))).toMatchObject({ role: 'head' });
      // a non-head `from` never steals headship
      await store.swapHead(created.corpId, uniq('acc-old'), uniq('acc-old'));
      expect(await store.membershipOf(uniq('acc-new'))).toMatchObject({ role: 'head' });
    });

    it('swapHead is a no-op when the target already left — never commits a headless corp', async () => {
      const store = make();
      const created = await store.createCorp(uniq('Orphanproof'), uniq('acc-head'), 'head');
      if (!created.ok) throw new Error('expected ok');
      await store.addMember(created.corpId, uniq('acc-gone'), 'gone', 'member');
      // The target vanishes between the service's membership check and the swap
      // (the TOCTOU window corpService.transfer leaves open).
      await store.removeMember(created.corpId, uniq('acc-gone'));
      await store.swapHead(created.corpId, uniq('acc-head'), uniq('acc-gone'));
      expect(await store.membershipOf(uniq('acc-head'))).toMatchObject({ role: 'head' });
    });

    it('removeCorp releases every member; the audit trail survives, newest first', async () => {
      const store = make();
      const created = await store.createCorp(uniq('Doomed'), uniq('acc-x'), 'xena', 1);
      if (!created.ok) throw new Error('expected ok');
      await store.addMember(created.corpId, uniq('acc-y'), 'yuri', 'member');
      await store.appendAudit({
        corpId: created.corpId,
        at: 2,
        actor: uniq('acc-x'),
        action: 'disband',
        target: uniq('acc-y'),
        detail: 'why',
      });
      const names = await store.battleNames([created.corpId, uniq('unknown-corp')]);
      expect([...names]).toEqual([[created.corpId, uniq('Doomed')]]);
      await store.removeCorp(created.corpId);
      expect(await store.battleNames([created.corpId])).toEqual(names);
      expect(await store.getCorp(created.corpId)).toBeNull();
      expect(await store.membershipOf(uniq('acc-x'))).toBeNull();
      expect(await store.membershipOf(uniq('acc-y'))).toBeNull();
      const audit = await store.auditOf(created.corpId);
      expect(audit).toHaveLength(2);
      expect(audit[0]).toMatchObject({
        at: 2,
        action: 'disband',
        target: uniq('acc-y'),
        detail: 'why',
      });
      expect(audit[1]).toMatchObject({ at: 1, action: 'create' });
    });

    it('listCorps counts accepted members only (recruits pending)', async () => {
      const store = make();
      const created = await store.createCorp(uniq('Counted'), uniq('acc-c1'), 'c1');
      if (!created.ok) throw new Error('expected ok');
      await store.addMember(created.corpId, uniq('acc-c2'), 'c2', 'member');
      await store.addMember(created.corpId, uniq('acc-c3'), 'c3', 'recruit');
      const summary = (await store.listCorps()).find((c) => c.corpId === created.corpId);
      expect(summary).toMatchObject({ name: uniq('Counted'), members: 2 });
      expect(await store.membersOf(created.corpId)).toHaveLength(3);
    });

    // AVA-2 — influence: credited on earn, debited atomically, never negative.
    it('influence starts at 0, credits, and spends atomically without overdrawing', async () => {
      const store = make();
      const created = await store.createCorp(uniq('Rich'), uniq('acc-inf'), 'r');
      if (!created.ok) throw new Error('expected ok');
      expect((await store.getCorp(created.corpId))?.influence).toBe(0);
      await store.addInfluence(created.corpId, 250);
      await store.addInfluence(created.corpId, -99); // non-positive credit is ignored
      expect((await store.getCorp(created.corpId))?.influence).toBe(250);
      expect(await store.spendInfluence(created.corpId, 100)).toEqual({ ok: true });
      expect((await store.getCorp(created.corpId))?.influence).toBe(150);
      // over-spend is refused and changes nothing
      expect(await store.spendInfluence(created.corpId, 1000)).toEqual({
        ok: false,
        code: 'E_INSUFFICIENT',
      });
      expect((await store.getCorp(created.corpId))?.influence).toBe(150);
    });

    // AVA-3 — readiness flags: corp pool + player consent, cleared on leave/disband.
    it('corp/player readiness flags populate the pool and clear on membership loss', async () => {
      const store = make();
      const created = await store.createCorp(uniq('Ready'), uniq('acc-rdyh'), 'head');
      if (!created.ok) throw new Error('expected ok');
      await store.addMember(created.corpId, uniq('acc-rdyp'), 'pat', 'member');
      expect(await store.readyFormatsOf(created.corpId)).toBeNull();
      await store.setCorpReady(created.corpId, 111, [2]);
      expect(await store.readyFormatsOf(created.corpId)).toEqual([2]);
      const pool = (await store.listReadyCorps()).find((c) => c.corpId === created.corpId);
      expect(pool).toMatchObject({ name: uniq('Ready'), readySince: 111, formats: [2] });
      // CORP-7: readying again changes the formats only — the corp keeps its place in the pool.
      await store.setCorpReady(created.corpId, 999, [2, 3, 5]);
      expect(await store.readyFormatsOf(created.corpId)).toEqual([2, 3, 5]);
      const again = (await store.listReadyCorps()).find((c) => c.corpId === created.corpId);
      expect(again).toMatchObject({ readySince: 111, formats: [2, 3, 5] });

      await store.setPlayerReady(uniq('acc-rdyp'), created.corpId, 222);
      await store.setPlayerReady(uniq('acc-rdyh'), created.corpId, 223);
      expect(await store.readyPlayersOf(created.corpId)).toHaveLength(2);
      // leaving the corp revokes the player's consent
      await store.removeMember(created.corpId, uniq('acc-rdyp'));
      expect(await store.readyPlayersOf(created.corpId)).toEqual([uniq('acc-rdyh')]);
      // disband clears the corp flag AND remaining consents
      await store.removeCorp(created.corpId);
      expect(await store.readyFormatsOf(created.corpId)).toBeNull();
      expect(await store.readyPlayersOf(created.corpId)).toHaveLength(0);
    });
  });
}

// AVA-4 — the challenge store: one pending per pair, exactly-once close, expiry sweep.
function challenge(
  id: string,
  challenger: string,
  target: string,
  expiresAt: number,
): AvaChallenge {
  return {
    id,
    challengerCorp: challenger,
    targetCorp: target,
    format: 2,
    cost: 100,
    status: 'pending',
    createdAt: 0,
    expiresAt,
  };
}

function avaChallengeStoreContract(
  name: string,
  make: () => AvaChallengeStore,
  uniq: (p: string) => string,
): void {
  describe(`AvaChallengeStore — ${name}`, () => {
    it('inserts a pending challenge and reads it back for either party', async () => {
      const store = make();
      const [a, b] = [uniq('corp-a'), uniq('corp-b')];
      expect(await store.createChallenge(challenge(uniq('ch1'), a, b, 500))).toEqual({ ok: true });
      expect(await store.getChallenge(uniq('ch1'))).toMatchObject({
        challengerCorp: a,
        targetCorp: b,
        status: 'pending',
      });
      expect(await store.challengesOf(a)).toHaveLength(1);
      expect(await store.challengesOf(b)).toHaveLength(1); // visible to the target too
    });

    it('CORP-7: a challenge keeps its format', async () => {
      const store = make();
      const [a, b] = [uniq('c-a7'), uniq('c-b7')];
      await store.createChallenge({
        ...challenge(uniq('ch-5v5'), a, b, 500),
        format: 5,
        cost: 250,
      });
      expect(await store.getChallenge(uniq('ch-5v5'))).toMatchObject({ format: 5, cost: 250 });
      expect((await store.challengesOf(b))[0]).toMatchObject({ format: 5 });
    });

    it('rejects a second PENDING challenge for the same pair', async () => {
      const store = make();
      const [a, b] = [uniq('c-a2'), uniq('c-b2')];
      await store.createChallenge(challenge(uniq('ch-a'), a, b, 500));
      expect(await store.createChallenge(challenge(uniq('ch-b'), a, b, 600))).toEqual({
        ok: false,
        code: 'E_ALREADY_CHALLENGED',
      });
    });

    it('closeChallenge is exactly-once: the second transition is a no-op', async () => {
      const store = make();
      const [a, b] = [uniq('c-a3'), uniq('c-b3')];
      await store.createChallenge(challenge(uniq('ch-c'), a, b, 500));
      expect(await store.closeChallenge(uniq('ch-c'), 'accepted')).toBe(true);
      expect(await store.closeChallenge(uniq('ch-c'), 'declined')).toBe(false); // already closed
      expect((await store.getChallenge(uniq('ch-c')))?.status).toBe('accepted');
      // closing the pair is free again once the first is terminal
      expect(await store.createChallenge(challenge(uniq('ch-d'), a, b, 700))).toEqual({ ok: true });
    });

    it('duePending returns only pending challenges past their expiry', async () => {
      const store = make();
      const [a, b] = [uniq('c-a4'), uniq('c-b4')];
      await store.createChallenge(challenge(uniq('ch-e'), a, b, 1000));
      // Membership checks (not absolute length) so the shared Postgres table's other
      // rows don't perturb this: our own row is due only once `now` reaches its expiry.
      expect((await store.duePending(500)).map((c) => c.id)).not.toContain(uniq('ch-e'));
      expect((await store.duePending(1000)).map((c) => c.id)).toContain(uniq('ch-e'));
      await store.closeChallenge(uniq('ch-e'), 'expired');
      expect((await store.duePending(2000)).map((c) => c.id)).not.toContain(uniq('ch-e'));
    });

    it('AVA-6: roster window stamps only accepted rows; closeMatchup is exactly-once', async () => {
      const store = make();
      const [a, b] = [uniq('c-a5'), uniq('c-b5')];
      await store.createChallenge(challenge(uniq('ch-f'), a, b, 1000));
      // pending → no window stamped (accept must come first)
      await store.openRosterWindow(uniq('ch-f'), 5000);
      expect((await store.getChallenge(uniq('ch-f')))?.pauseEndsAt).toBeUndefined();
      // and no matchup close either — the row is not accepted
      expect(await store.closeMatchup(uniq('ch-f'), 'locked')).toBe(false);
      expect(await store.endMatchup(uniq('ch-f'))).toBe(false); // AVA-8: not locked

      await store.closeChallenge(uniq('ch-f'), 'accepted');
      await store.openRosterWindow(uniq('ch-f'), 5000);
      expect((await store.getChallenge(uniq('ch-f')))?.pauseEndsAt).toBe(5000);
      // dueRosters keys off the stamped deadline
      expect((await store.dueRosters(4999)).map((c) => c.id)).not.toContain(uniq('ch-f'));
      expect((await store.dueRosters(5000)).map((c) => c.id)).toContain(uniq('ch-f'));
      // accepted → terminal happens exactly once (the sweep race)
      expect(await store.closeMatchup(uniq('ch-f'), 'locked')).toBe(true);
      expect(await store.closeMatchup(uniq('ch-f'), 'cancelled')).toBe(false);
      expect((await store.getChallenge(uniq('ch-f')))?.status).toBe('locked');
      expect((await store.dueRosters(9999)).map((c) => c.id)).not.toContain(uniq('ch-f'));
      // AVA-7: a locked matchup shows up for the orchestrator sweep…
      expect((await store.lockedMatchups()).map((c) => c.id)).toContain(uniq('ch-f'));
      // AVA-8: locked → ended, exactly once (settlement's exactly-once gate)
      expect(await store.endMatchup(uniq('ch-f'))).toBe(true);
      expect(await store.endMatchup(uniq('ch-f'))).toBe(false);
      expect((await store.getChallenge(uniq('ch-f')))?.status).toBe('ended');
      // …and drops out once it is archived (ended).
      expect((await store.lockedMatchups()).map((c) => c.id)).not.toContain(uniq('ch-f'));
    });

    it('CORP-4: a locked matchup no map fits is cancelled exactly once', async () => {
      const store = make();
      const [a, b] = [uniq('c-a6'), uniq('c-b6')];
      await store.createChallenge(challenge(uniq('ch-g'), a, b, 1000));
      await store.closeChallenge(uniq('ch-g'), 'accepted');
      expect(await store.endMatchup(uniq('ch-g'), 'cancelled')).toBe(false); // not locked yet
      await store.closeMatchup(uniq('ch-g'), 'locked');
      expect(await store.endMatchup(uniq('ch-g'), 'cancelled')).toBe(true);
      expect(await store.endMatchup(uniq('ch-g'), 'cancelled')).toBe(false);
      expect(await store.endMatchup(uniq('ch-g'))).toBe(false); // nor settled afterwards
      expect((await store.getChallenge(uniq('ch-g')))?.status).toBe('cancelled');
      expect((await store.lockedMatchups()).map((c) => c.id)).not.toContain(uniq('ch-g'));
    });
  });
}

// AVA-8 — the result store: idempotent record keyed by matchup, newest-first reads.
function resultStoreContract(
  name: string,
  make: () => AvaResultStore,
  uniq: (p: string) => string,
): void {
  describe(`AvaResultStore — ${name}`, () => {
    it('records an outcome, reads it back, and is idempotent by matchup', async () => {
      const store = make();
      const [mu, a, b] = [uniq('r-mu'), uniq('r-a'), uniq('r-b')];
      await store.record({ matchupId: mu, challengerCorp: a, targetCorp: b, winnerCorp: a, at: 10 });
      expect(await store.get(mu)).toEqual({
        matchupId: mu,
        challengerCorp: a,
        targetCorp: b,
        winnerCorp: a,
        at: 10,
      });
      // A second record for the same matchup keeps the first (belt-and-braces).
      await store.record({ matchupId: mu, challengerCorp: a, targetCorp: b, winnerCorp: b, at: 20 });
      expect((await store.get(mu))?.winnerCorp).toBe(a);
      expect(await store.get(uniq('missing'))).toBeNull();
    });

    it('a draw stores a null winner; recent() returns newest first', async () => {
      const store = make();
      const [m1, m2, a, b] = [uniq('r-m1'), uniq('r-m2'), uniq('r-c'), uniq('r-d')];
      await store.record({ matchupId: m1, challengerCorp: a, targetCorp: b, winnerCorp: null, at: 5 });
      await store.record({ matchupId: m2, challengerCorp: a, targetCorp: b, winnerCorp: b, at: 9 });
      // Explicit big limit: the pg tables are SHARED across runs (see `stamp` above),
      // so rows accumulate — the default top-50 window eventually crowds out this
      // run's tiny `at` values (surfaced locally after ~15 gate runs in one day).
      const recent = (await store.recent(100_000)).filter(
        (r) => r.matchupId === m1 || r.matchupId === m2,
      );
      expect(recent.map((r) => r.matchupId)).toEqual([m2, m1]); // newest (at=9) first
      expect(recent[1]?.winnerCorp).toBeNull();
    });

    it('statsForCorp counts a corp matches (either side) and its wins', async () => {
      const store = make();
      const [a, b, c] = [uniq('s-a'), uniq('s-b'), uniq('s-c')];
      await store.record({ matchupId: uniq('sm1'), challengerCorp: a, targetCorp: b, winnerCorp: a, at: 1 });
      await store.record({ matchupId: uniq('sm2'), challengerCorp: b, targetCorp: a, winnerCorp: b, at: 2 });
      await store.record({ matchupId: uniq('sm3'), challengerCorp: a, targetCorp: c, winnerCorp: null, at: 3 });
      expect(await store.statsForCorp(a)).toEqual({ matches: 3, wins: 1 }); // 3 matches, 1 win
      expect(await store.statsForCorp(b)).toEqual({ matches: 2, wins: 1 });
      expect(await store.statsForCorp(uniq('none'))).toEqual({ matches: 0, wins: 0 });
    });

    it('keeps the battle’s format and breakdown (CORP-9)', async () => {
      const store = make();
      const [mu, a, b] = [uniq('f-mu'), uniq('f-a'), uniq('f-b')];
      const report: AvaBattleReport = {
        reason: 'domination',
        warAt: 7,
        provinces: 9,
        sides: { challenger: { score: 420, provinces: 6 }, target: { score: 90, provinces: 1 } },
        seats: [
          { side: 'challenger', accountId: 'acc-1', login: 'one', score: 420, provinces: 6, out: false },
          { side: 'target', accountId: null, login: null, score: 90, provinces: 1, out: true },
        ],
      };
      await store.record({ matchupId: mu, challengerCorp: a, targetCorp: b, winnerCorp: a, at: 3, format: 4, report });
      expect(await store.get(mu)).toEqual({
        matchupId: mu,
        challengerCorp: a,
        targetCorp: b,
        winnerCorp: a,
        at: 3,
        format: 4,
        report: structuredClone(report),
      });
      report.seats[0]!.score = 0; // the stored breakdown is not the caller's object
      expect((await store.get(mu))?.report?.seats[0]?.score).toBe(420);
    });

    it('resultsOf: a corp’s battles on either side, newest first, 2 на 2 without a format (CORP-9)', async () => {
      const store = make();
      const [a, b, c] = [uniq('o-a'), uniq('o-b'), uniq('o-c')];
      await store.record({ matchupId: uniq('o1'), challengerCorp: a, targetCorp: b, winnerCorp: a, at: 1 });
      await store.record({ matchupId: uniq('o2'), challengerCorp: c, targetCorp: a, winnerCorp: c, at: 2, format: 5 });
      await store.record({ matchupId: uniq('o3'), challengerCorp: b, targetCorp: c, winnerCorp: b, at: 3, format: 3 });
      expect((await store.resultsOf(a)).map((r) => [r.matchupId, r.format])).toEqual([
        [uniq('o2'), 5],
        [uniq('o1'), 2],
      ]);
      await store.record({ matchupId: uniq('o2b'), challengerCorp: a, targetCorp: c, winnerCorp: null, at: 2 });
      expect((await store.resultsOf(a, 2, { at: 2, id: uniq('o2') })).map(r => r.matchupId))
        .toEqual([uniq('o2b'), uniq('o1')]);
      expect(await store.resultsOf(uniq('o-none'))).toEqual([]);
    });

    it('tallyOf: the record per rival and format (CORP-9)', async () => {
      const store = make();
      const [a, b, c] = [uniq('t-a'), uniq('t-b'), uniq('t-c')];
      await store.record({ matchupId: uniq('t1'), challengerCorp: a, targetCorp: b, winnerCorp: a, at: 1, format: 2 });
      await store.record({ matchupId: uniq('t2'), challengerCorp: b, targetCorp: a, winnerCorp: b, at: 2, format: 2 });
      await store.record({ matchupId: uniq('t3'), challengerCorp: a, targetCorp: b, winnerCorp: null, at: 3, format: 3 });
      await store.record({ matchupId: uniq('t4'), challengerCorp: c, targetCorp: a, winnerCorp: a, at: 4 });
      expect(await store.tallyOf(a)).toEqual([
        { opponent: b, format: 2, wins: 1, losses: 1, draws: 0 },
        { opponent: b, format: 3, wins: 0, losses: 0, draws: 1 },
        { opponent: c, format: 2, wins: 1, losses: 0, draws: 0 },
      ]);
      expect(await store.tallyOf(uniq('t-none'))).toEqual([]);
    });
  });
}

// Medals (corporations.md §3, MED-1) — permanent, idempotent per (account, medal).
function medalStoreContract(name: string, make: () => MedalStore, uniq: (p: string) => string): void {
  describe(`MedalStore — ${name}`, () => {
    it('grants idempotently, reads back newest-first, and reports `has`', async () => {
      const store = make();
      const acc = uniq('acc');
      expect(await store.grant({ accountId: acc, medalId: 'm1', corpId: uniq('c'), at: 10 })).toBe(true);
      expect(await store.grant({ accountId: acc, medalId: 'm1', corpId: uniq('c'), at: 20 })).toBe(false); // dup
      expect(await store.grant({ accountId: acc, medalId: 'm2', corpId: null, at: 30 })).toBe(true);
      expect(await store.has(acc, 'm1')).toBe(true);
      expect(await store.has(acc, 'nope')).toBe(false);
      const mine = await store.medalsOf(acc);
      expect(mine.map((m) => m.medalId)).toEqual(['m2', 'm1']); // newest (at=30) first
      expect(mine.find((m) => m.medalId === 'm1')?.at).toBe(10); // first grant kept, not overwritten
      expect(await store.medalsOf(uniq('other'))).toEqual([]);
    });
  });
}

/** ARS-4 — the drop-loop contract: the (match, account) claim is exactly-once, pity
 *  reads/writes round-trip, shard credits accumulate atomically. Both adapters. */
function dropStoreContract(name: string, make: () => DropStore, uniq: (p: string) => string): void {
  describe(`DropStore — ${name}`, () => {
    it('claim is exactly-once per (match, account); other pairs are independent', async () => {
      const store = make();
      const m = uniq('drop-m1');
      const acc = uniq('drop-acc');
      expect(await store.claim(m, acc)).toBe(true);
      expect(await store.claim(m, acc)).toBe(false); // a replayed match end rolls nothing
      expect(await store.claim(m, uniq('drop-other'))).toBe(true);
      expect(await store.claim(uniq('drop-m2'), acc)).toBe(true);
    });

    it('pity round-trips and defaults to 0; shard credits accumulate', async () => {
      const store = make();
      const acc = uniq('drop-pity');
      expect(await store.pityOf(acc)).toBe(0);
      await store.setPity(acc, 3);
      expect(await store.pityOf(acc)).toBe(3);
      await store.setPity(acc, 0);
      expect(await store.pityOf(acc)).toBe(0);
      expect(await store.shardsOf(acc)).toBe(0);
      await store.addShards(acc, 2);
      await store.addShards(acc, 5);
      expect(await store.shardsOf(acc)).toBe(7);
      expect(await store.shardsOf(uniq('drop-nobody'))).toBe(0);
    });

    it('stepPity reads and advances the streak in one step, also under concurrency', async () => {
      const store = make();
      const acc = uniq('drop-step');
      expect(await store.stepPity(acc, false, 3)).toBe(0); // unknown account starts at 0
      expect(await store.stepPity(acc, false, 3)).toBe(1);
      expect(await store.stepPity(acc, false, 3)).toBe(2); // the forced roll: resets
      expect(await store.pityOf(acc)).toBe(0);
      await store.stepPity(acc, true, 3); // a hit resets too
      expect(await store.pityOf(acc)).toBe(0);
      // Two rolls of one account at once (two matches ending together): the streaks
      // they report are serial, never the same value twice.
      await store.setPity(acc, 2);
      const seen = await Promise.all([
        store.stepPity(acc, false, 3),
        store.stepPity(acc, false, 3),
      ]);
      expect(seen.sort()).toEqual([0, 2]);
      expect(await store.pityOf(acc)).toBe(1);
    });
  });
}

// AVA-7 — the session store: one per matchup/instance, read by match or by matchup.
/** ARS-2 — the arsenal contract: idempotent grant, owner-guarded transfer/consume,
 *  soulbound never moves. Run against BOTH adapters. */
function arsenalStoreContract(
  name: string,
  make: () => ArsenalStore,
  uniq: (p: string) => string,
): void {
  describe(`ArsenalStore — ${name}`, () => {
    const blueprint = (itemId: string, accountId: string, defId = 'cruiser'): OwnedArsenalItem => ({
      itemId,
      accountId,
      kind: 'hull',
      form: 'blueprint',
      defId,
      soulbound: true,
      origin: 'starter',
      acquiredAt: 1,
    });
    const instance = (itemId: string, accountId: string): OwnedArsenalItem => ({
      itemId,
      accountId,
      kind: 'module',
      form: 'instance',
      defId: 'ion_engine',
      grade: 2,
      soulbound: false,
      durability: 5,
      origin: 'auction',
      acquiredAt: 2,
    });

    it('grant is idempotent by itemId — a replayed grant never duplicates or rewrites', async () => {
      const store = make();
      const [acc, item] = [uniq('acc-g'), uniq('it-g')];
      await store.grant(blueprint(item, acc));
      await store.grant({ ...blueprint(item, uniq('acc-thief')), defId: 'dropship' }); // replay → no-op
      const owned = await store.get(item);
      expect(owned).toMatchObject({ accountId: acc, defId: 'cruiser' }); // first write won
      expect(await store.listOf(acc)).toHaveLength(1);
    });

    it('lists an account’s items round-tripped byte-for-byte, sorted', async () => {
      const store = make();
      const acc = uniq('acc-l');
      await store.grant(instance(uniq('it-b'), acc));
      await store.grant(blueprint(uniq('it-a'), acc, 'scout_drone'));
      const items = await store.listOf(acc);
      expect(items.map((i) => i.kind)).toEqual(['hull', 'module']); // sorted by kind first
      expect(items[1]).toMatchObject({ grade: 2, durability: 5, origin: 'auction' });
      expect(await store.listOf(uniq('acc-other'))).toHaveLength(0); // scoped by owner
    });

    it('transfer moves ownership exactly once — the double-sell loses', async () => {
      const store = make();
      const [seller, buyer1, buyer2, item] = [uniq('a-s'), uniq('a-b1'), uniq('a-b2'), uniq('it-t')];
      await store.grant(instance(item, seller));
      expect(await store.transfer(item, seller, buyer1)).toEqual({ ok: true });
      // the second buyer's transfer references the OLD owner — nothing changes
      expect(await store.transfer(item, seller, buyer2)).toEqual({ ok: false, code: 'E_NOT_OWNER' });
      expect((await store.get(item))?.accountId).toBe(buyer1);
    });

    it('a SOULBOUND item never transfers (anti-RMT, structural)', async () => {
      const store = make();
      const [acc, item] = [uniq('a-sb'), uniq('it-sb')];
      await store.grant(blueprint(item, acc)); // soulbound: true
      expect(await store.transfer(item, acc, uniq('a-x'))).toEqual({
        ok: false,
        code: 'E_SOULBOUND',
      });
      expect((await store.get(item))?.accountId).toBe(acc);
    });

    it('consume removes only the owner’s item, once', async () => {
      const store = make();
      const [acc, item] = [uniq('a-c'), uniq('it-c')];
      await store.grant(instance(item, acc));
      expect(await store.consume(item, uniq('a-notmine'))).toBe(false); // owner-guard
      expect(await store.consume(item, acc)).toBe(true);
      expect(await store.consume(item, acc)).toBe(false); // already gone
      expect(await store.get(item)).toBeNull();
    });

    it('wear decrements an instance’s durability, clamped at 0 (ARS-6 rental sink)', async () => {
      const store = make();
      const [acc, item] = [uniq('a-w'), uniq('it-w')];
      await store.grant(instance(item, acc)); // durability: 5
      expect(await store.wear(item, 2)).toEqual({ durability: 3 });
      expect(await store.wear(item, 10)).toEqual({ durability: 0 }); // clamped, never negative
      expect((await store.get(item))?.durability).toBe(0);
    });

    it('wear is a no-op on a blueprint (no durability field) and null on a missing item', async () => {
      const store = make();
      const [acc, item] = [uniq('a-wb'), uniq('it-wb')];
      await store.grant(blueprint(item, acc)); // no durability
      expect(await store.wear(item, 1)).toEqual({ durability: undefined });
      expect(await store.wear(uniq('nope'), 1)).toBeNull();
    });
  });
}

function corpRentStoreContract(
  name: string,
  make: () => CorpRentStore,
  uniq: (p: string) => string,
): void {
  describe(`CorpRentStore — ${name}`, () => {
    it('rent is atomic — an item can be on rent to at most one war at a time', async () => {
      const store = make();
      const [item, corp, mu1, mu2, acc] = [uniq('it'), uniq('corp'), uniq('mu1'), uniq('mu2'), uniq('acc')];
      expect(await store.rent({ itemId: item, corpId: corp, matchupId: mu1, accountId: acc, rentedAt: 1 })).toBe(true);
      // same item, a second war — refused, first rental untouched
      expect(await store.rent({ itemId: item, corpId: corp, matchupId: mu2, accountId: acc, rentedAt: 2 })).toBe(false);
      expect(await store.activeForMatchup(mu1)).toHaveLength(1);
      expect(await store.activeForMatchup(mu2)).toHaveLength(0);
    });

    it('activeForAccount scopes to the (matchup, account) pair', async () => {
      const store = make();
      const [itemA, itemB, corp, mu, acc1, acc2] = [
        uniq('it-a'), uniq('it-b'), uniq('corp'), uniq('mu'), uniq('acc1'), uniq('acc2'),
      ];
      await store.rent({ itemId: itemA, corpId: corp, matchupId: mu, accountId: acc1, rentedAt: 1 });
      await store.rent({ itemId: itemB, corpId: corp, matchupId: mu, accountId: acc2, rentedAt: 1 });
      expect((await store.activeForAccount(mu, acc1)).map((r) => r.itemId)).toEqual([itemA]);
      expect((await store.activeForAccount(mu, acc2)).map((r) => r.itemId)).toEqual([itemB]);
    });

    it('closeRent is exactly-once — a replayed war-end return changes nothing the second time', async () => {
      const store = make();
      const [item, corp, mu, acc] = [uniq('it-c'), uniq('corp'), uniq('mu-c'), uniq('acc')];
      await store.rent({ itemId: item, corpId: corp, matchupId: mu, accountId: acc, rentedAt: 1 });
      expect(await store.closeRent(mu, item)).toBe(true); // first close wins
      expect(await store.closeRent(mu, item)).toBe(false); // replay — nothing to close
      expect(await store.activeForMatchup(mu)).toHaveLength(0);
      // the item is free again — a NEW war can rent it
      expect(await store.rent({ itemId: item, corpId: corp, matchupId: uniq('mu2'), accountId: acc, rentedAt: 2 })).toBe(true);
    });

    it('pendingMatchups lists each matchup holding a rental once, until it is returned', async () => {
      const store = make();
      const [itemA, itemB, corp, mu, acc] = [uniq('it-p1'), uniq('it-p2'), uniq('corp'), uniq('mu-p'), uniq('acc')];
      await store.rent({ itemId: itemA, corpId: corp, matchupId: mu, accountId: acc, rentedAt: 1 });
      await store.rent({ itemId: itemB, corpId: corp, matchupId: mu, accountId: acc, rentedAt: 1 });
      expect((await store.pendingMatchups()).filter((id) => id === mu)).toEqual([mu]);
      await store.closeRent(mu, itemA);
      await store.closeRent(mu, itemB);
      expect(await store.pendingMatchups()).not.toContain(mu);
    });
  });
}

function sessionStoreContract(
  name: string,
  make: () => AvaSessionStore,
  uniq: (p: string) => string,
): void {
  describe(`AvaSessionStore — ${name}`, () => {
    it('creates a session, reads it by match and by matchup, round-tripping seats', async () => {
      const store = make();
      const [match, matchup] = [uniq('s-match'), uniq('s-mu')];
      const seats = { [uniq('acc-a')]: 'slot_a', [uniq('acc-b')]: 'slot_b' };
      expect(await store.create({ matchId: match, matchupId: matchup, mapId: 'ava-duel-1', seats, at: 7 })).toEqual({
        ok: true,
      });
      expect(await store.byMatch(match)).toEqual({
        matchId: match,
        matchupId: matchup,
        mapId: 'ava-duel-1',
        seats,
        at: 7,
      });
      expect((await store.byMatchup(matchup))?.matchId).toBe(match);
      expect(await store.byMatch(uniq('missing'))).toBeNull();
    });

    it('rejects a second session for the same matchup or the same match id', async () => {
      const store = make();
      const [match, matchup] = [uniq('s-m2'), uniq('s-mu2')];
      await store.create({ matchId: match, matchupId: matchup, mapId: 'ava-duel-1', seats: {}, at: 1 });
      // same matchup, different match id → rejected (one session per matchup)
      expect(
        await store.create({ matchId: uniq('s-m3'), matchupId: matchup, mapId: 'ava-duel-1', seats: {}, at: 2 }),
      ).toEqual({ ok: false, code: 'E_SESSION_EXISTS' });
      // same match id, different matchup → rejected (PK)
      expect(
        await store.create({ matchId: match, matchupId: uniq('s-mu3'), mapId: 'ava-duel-1', seats: {}, at: 3 }),
      ).toEqual({ ok: false, code: 'E_SESSION_EXISTS' });
    });

    it('AVA-8: dueWar keys off warAt; markWarDeclared stamps exactly once', async () => {
      const store = make();
      const [match, matchup] = [uniq('s-m4'), uniq('s-mu4')];
      await store.create({
        matchId: match,
        matchupId: matchup,
        mapId: 'ava-duel-1',
        seats: {},
        at: 1,
        warAt: 100,
      });
      // a session WITHOUT a war schedule never enters the queue (pre-S6 rows)
      const [legacy, legacyMu] = [uniq('s-m5'), uniq('s-mu5')];
      await store.create({ matchId: legacy, matchupId: legacyMu, mapId: 'ava-duel-1', seats: {}, at: 1 });
      expect(await store.markWarDeclared(legacy, 50)).toBe(false);

      expect((await store.dueWar(99)).map((s) => s.matchId)).not.toContain(match); // not due yet
      expect((await store.dueWar(100)).map((s) => s.matchId)).toContain(match);
      expect((await store.dueWar(100)).map((s) => s.matchId)).not.toContain(legacy);

      expect(await store.markWarDeclared(match, 100)).toBe(true);
      expect(await store.markWarDeclared(match, 101)).toBe(false); // exactly once
      expect((await store.byMatch(match))?.warDeclaredAt).toBe(100);
      expect((await store.dueWar(9999)).map((s) => s.matchId)).not.toContain(match); // out of the queue
    });
  });
}

function rosterStoreContract(
  name: string,
  make: () => { challenges: AvaChallengeStore; roster: AvaRosterStore },
  uniq: (p: string) => string,
): void {
  describe(`AvaRosterStore — ${name}`, () => {
    const entry = (matchupId: string, accountId: string, side: AvaSide): AvaRosterEntry => ({
      matchupId,
      accountId,
      side,
      source: 'self',
      at: 1,
    });
    /** A real accepted matchup row to roster against (the Postgres cap guard
     *  serializes on it via FOR UPDATE). */
    async function acceptedMatchup(stores: ReturnType<typeof make>, id: string): Promise<void> {
      await stores.challenges.createChallenge(
        challenge(id, uniq(`${id}-a`), uniq(`${id}-b`), 1000),
      );
      await stores.challenges.closeChallenge(id, 'accepted');
    }

    it('one row per (matchup, account); the per-side cap is guarded', async () => {
      const stores = make();
      const id = uniq('mu1');
      await acceptedMatchup(stores, id);
      expect(await stores.roster.addEntry(entry(id, uniq('p1'), 'challenger'), 2)).toEqual({
        ok: true,
      });
      expect(await stores.roster.addEntry(entry(id, uniq('p1'), 'challenger'), 2)).toEqual({
        ok: false,
        code: 'E_ALREADY_ROSTERED',
      });
      expect(await stores.roster.addEntry(entry(id, uniq('p2'), 'challenger'), 2)).toEqual({
        ok: true,
      });
      expect(await stores.roster.addEntry(entry(id, uniq('p3'), 'challenger'), 2)).toEqual({
        ok: false,
        code: 'E_ROSTER_FULL',
      });
      // The OTHER side has its own cap.
      expect(await stores.roster.addEntry(entry(id, uniq('p3'), 'target'), 2)).toEqual({
        ok: true,
      });
      expect(await stores.roster.rosterOf(id)).toHaveLength(3);
    });

    it('replaceSide swaps one side wholesale and leaves the other untouched', async () => {
      const stores = make();
      const id = uniq('mu2');
      await acceptedMatchup(stores, id);
      await stores.roster.addEntry(entry(id, uniq('q1'), 'challenger'), 4);
      await stores.roster.addEntry(entry(id, uniq('q2'), 'target'), 4);
      await stores.roster.replaceSide(id, 'challenger', [
        { ...entry(id, uniq('q3'), 'challenger'), source: 'flagged' },
        { ...entry(id, uniq('q4'), 'challenger'), source: 'flagged' },
      ]);
      const rows = await stores.roster.rosterOf(id);
      expect(rows.filter((r) => r.side === 'challenger').map((r) => r.accountId).sort()).toEqual(
        [uniq('q3'), uniq('q4')].sort(),
      );
      expect(rows.filter((r) => r.side === 'target').map((r) => r.accountId)).toEqual([uniq('q2')]);
    });
  });
}


// AVA-9 — the public feed store: append-only, newest-first, `before`-`at` pagination.
// `at` values are salted per run so pages on the SHARED Postgres tables stay unique.
function feedStoreContract(name: string, make: () => AvaFeedStore, uniq: (p: string) => string): void {
  describe(`AvaFeedStore — ${name}`, () => {
    it('appends matchup + result rows and reads them newest-first, paginating by `before`', async () => {
      const store = make();
      const [a, b] = [uniq('A'), uniq('B')];
      const tag = uniq('t');
      const base = Date.now();
      await store.append({
        id: uniq('f1'),
        at: base + 10,
        kind: 'matchup',
        challengerCorp: a,
        challengerName: `${tag}-A`,
        targetCorp: b,
        targetName: `${tag}-B`,
      });
      await store.append({
        id: uniq('f2'),
        at: base + 20,
        kind: 'result',
        challengerCorp: a,
        challengerName: `${tag}-A`,
        targetCorp: b,
        targetName: `${tag}-B`,
        winnerCorp: a,
      });
      const mine = (rows: FeedEntry[]): AvaFeedEntry[] =>
        rows.filter(isAvaFeedEntry).filter((r) => r.challengerName === `${tag}-A`);
      const all = mine(await store.recent(50, base + 1_000));
      expect(all.map((r) => r.kind)).toEqual(['result', 'matchup']); // newest first
      expect(all[0]).toMatchObject({ kind: 'result', winnerCorp: a });
      expect(all[1]).toMatchObject({ kind: 'matchup' }); // a matchup carries no winner
      expect(all[1]?.winnerCorp).toBeUndefined();
      // the `before` cursor excludes rows at/after the cursor `at`
      const page = mine(await store.recent(50, base + 20));
      expect(page.map((r) => r.kind)).toEqual(['matchup']);
    });

    // CORP-1: a corporation's own facts ride the same feed. A year ahead of the clock, so
    // these rows top the shared Postgres table whatever earlier runs left there.
    it('keeps a corporation\'s own facts, lands each id once and reads only the asked kinds', async () => {
      const store = make();
      const corpId = uniq('corp');
      const base = Date.now() + 365 * 24 * 3_600_000;
      const facts: FeedEntry[] = [
        { id: uniq('founded'), at: base + 1, kind: 'founded', corpId, corpName: 'Corp' },
        { id: uniq('level'), at: base + 2, kind: 'level', corpId, corpName: 'Corp', level: 2 },
        { id: uniq('medal'), at: base + 3, kind: 'medal', corpId, corpName: 'Corp', medalId: 'm' },
      ];
      for (const fact of [...facts, facts[1]!]) await store.append(fact); // a replayed write
      const ours = (rows: FeedEntry[]): FeedEntry[] =>
        rows.filter((r) => !isAvaFeedEntry(r) && r.corpId === corpId);
      expect(ours(await store.recent(50, base + 10))).toEqual([...facts].reverse());
      expect(ours(await store.recent(50, base + 10, ['level']))).toEqual([facts[1]]);
      const battles = await store.recent(50, base + 10, AVA_FEED_KINDS);
      expect(battles.every(isAvaFeedEntry)).toBe(true);
    });
  });
}

// CORP-1 — the admin's announcements: shown while their period lasts, until removed.
function announcementStoreContract(
  name: string,
  make: () => AnnouncementStore,
  uniq: (p: string) => string,
): void {
  describe(`AnnouncementStore — ${name}`, () => {
    it('shows an announcement in its period; a removal hides it and is answered once', async () => {
      const store = make();
      const base = Date.now() + 365 * 24 * 3_600_000;
      const note = (id: string, at: number, until: number | null): NewsAnnouncement => ({
        id: uniq(id),
        at,
        kind: 'event',
        pinned: id === 'pinned',
        until,
        title: { ru: `Новость ${id}`, en: `News ${id}` },
        body: { ru: 'Строка 1\nСтрока 2', en: '' },
      });
      const open = note('open', base + 1, null);
      const timed = note('timed', base + 2, base + 100);
      const pinned = note('pinned', base + 3, base + 50);
      for (const n of [open, timed, pinned]) await store.add(n);
      await store.add({ ...open, title: { ru: 'Другая', en: '' } }); // same id: no overwrite
      const ids = (list: NewsAnnouncement[]): string[] =>
        list.map((n) => n.id).filter((id) => [open.id, timed.id, pinned.id].includes(id));
      expect(ids(await store.active(base + 10))).toEqual([pinned.id, timed.id, open.id]);
      expect((await store.active(base + 10)).find((n) => n.id === pinned.id)).toEqual(pinned);
      expect((await store.active(base + 10)).find((n) => n.id === open.id)?.title.ru).toBe('Новость open');
      // The period is exclusive at its end; an expired one stays on the admin's list.
      expect(ids(await store.active(base + 50))).toEqual([timed.id, open.id]);
      expect(ids(await store.recent(50))).toEqual([pinned.id, timed.id, open.id]);
      expect(await store.remove(timed.id, base + 20)).toBe(true);
      expect(await store.remove(timed.id, base + 21)).toBe(false);
      expect(await store.remove(uniq('missing'), base + 21)).toBe(false);
      expect(ids(await store.active(base + 30))).toEqual([pinned.id, open.id]);
      expect(ids(await store.recent(50))).toEqual([pinned.id, open.id]);
    });
  });
}

matchStoreContract('memory', () => new MemoryMatchStore(), (p) => p);
accountStoreContract('memory', () => new MemoryAccountStore(), (p) => p);
commanderStoreContract('memory', () => new MemoryCommanderStore(), (p) => p);
receiptStoreContract('memory', () => new MemoryReceiptStore(), (p) => p);
userStoreContract('memory', () => new MemoryUserStore(), (p) => p);
feedStoreContract('memory', () => new MemoryAvaFeedStore(), (p) => p);
announcementStoreContract('memory', () => new MemoryAnnouncementStore(), (p) => p);
corpStoreContract(
  'memory',
  () => new MemoryCorpStore(),
  (p) => p,
);
avaChallengeStoreContract(
  'memory',
  () => new MemoryAvaChallengeStore(),
  (p) => p,
);
rosterStoreContract(
  'memory',
  () => ({ challenges: new MemoryAvaChallengeStore(), roster: new MemoryAvaRosterStore() }),
  (p) => p,
);
resultStoreContract('memory', () => new MemoryAvaResultStore(), (p) => p);
sessionStoreContract('memory', () => new MemoryAvaSessionStore(), (p) => p);
arsenalStoreContract('memory', () => new MemoryArsenalStore(), (p) => p);
corpRentStoreContract('memory', () => new MemoryCorpRentStore(), (p) => p);
dropStoreContract('memory', () => new MemoryDropStore(), (p) => p);
medalStoreContract('memory', () => new MemoryMedalStore(), (p) => p);

// Postgres adapters — only when a DATABASE_URL is provided (skipped in CI without a
// DB, so the gate stays green). Verified locally against a real Postgres 16.
const DB = process.env.DATABASE_URL;
describe.skipIf(!DB)('Postgres adapters', () => {
  const pool = new Pool({ connectionString: DB });

  beforeAll(async () => {
    await migrate(pool);
  });

  afterAll(async () => {
    await pool.end();
  });

  it('backfills legacy finish once from original creation and scaled game duration, preserving the frozen state', async () => {
    const store = new PostgresMatchStore(pool);
    const id = `legacy-archive-${process.pid}-${Date.now()}`;
    const createdAt = 1_790_000_000_000;
    const s = state();
    s.startedAt = 0;
    s.time = 2000; // Old snapshots could keep ticking after their actual finish.
    s.match.status = 'ended';
    s.match.endedAt = 1000;
    await store.save({ ...snap(id, 1, s), status: 'ended', createdAt,
      clock: { gameTime: 2000, wallTime: createdAt + 90000, timeScale: 2, running: false } });
    await pool.query(`UPDATE matches SET ended_at = NULL, archive_meta = NULL, archive_state_bytes = NULL, updated_at = $2 WHERE id = $1`, [id, new Date(createdAt + 90000)]);
    await migrate(pool);
    expect(await store.load(id)).toMatchObject({ state: s, createdAt, endedAt: createdAt + 500 });
    expect(await store.archiveMetadata([id], createdAt)).toMatchObject([
      { matchId: id, createdAt, endedAt: createdAt + 500, gameTime: 2000, timeScale: 2 },
    ]);
    expect(await store.loadArchive(id, createdAt, 2 * 1024 * 1024)).toMatchObject({ state: s });
    expect(await store.loadArchive(id, createdAt, 1)).toBeNull();
    await pool.query(`UPDATE matches SET updated_at = now() WHERE id = $1`, [id]);
    await migrate(pool);
    expect(await store.load(id)).toMatchObject({ state: s, createdAt, endedAt: createdAt + 500 });
  });

  it('joins archive ownership in PostgreSQL and excludes expired or foreign worlds', async () => {
    const store = new PostgresMatchStore(pool);
    const accounts = new PostgresAccountStore(pool);
    const catalog = new PostgresArchiveCatalog(pool);
    const tag = `archive-owner-${process.pid}-${Date.now()}`;
    const endedAt = 1_800_000_001_000;
    const s = state(); s.match.status = 'ended';
    for (const suffix of ['mine', 'foreign', 'expired']) {
      const id = `${tag}-${suffix}`;
      await store.save({ ...snap(id, 1, s), status: 'ended', createdAt: endedAt - 2000,
        endedAt: suffix === 'expired' ? endedAt - 1000 : endedAt });
      await accounts.resolveSeat(id, suffix === 'foreign' ? `${tag}-other` : tag, ['p1']);
    }
    expect((await catalog.list(tag, endedAt - 1)).map((row) => row.matchId)).toEqual([`${tag}-mine`]);
    expect(await catalog.list(`${tag}' OR true --`, endedAt - 1)).toEqual([]);
  });

  // The corp contract from above, against the real tables. The stamp keeps names and
  // account ids unique across runs (shared tables) while STABLE within one run — the
  // contract asks for the same key several times and must get the same id back.
  const stamp = `${process.pid}_${Date.now()}`;
  corpStoreContract(
    'postgres',
    () => new PostgresCorpStore(pool),
    (p) => `${p}_${stamp}`,
  );
  avaChallengeStoreContract(
    'postgres',
    () => new PostgresAvaChallengeStore(pool),
    (p) => `${p}_${stamp}`,
  );
  rosterStoreContract(
    'postgres',
    () => ({
      challenges: new PostgresAvaChallengeStore(pool),
      roster: new PostgresAvaRosterStore(pool),
    }),
    (p) => `${p}_${stamp}`,
  );
  resultStoreContract('postgres', () => new PostgresAvaResultStore(pool), (p) => `${p}_${stamp}`);
  sessionStoreContract('postgres', () => new PostgresAvaSessionStore(pool), (p) => `${p}_${stamp}`);
  arsenalStoreContract('postgres', () => new PostgresArsenalStore(pool), (p) => `${p}_${stamp}`);
  corpRentStoreContract('postgres', () => new PostgresCorpRentStore(pool), (p) => `${p}_${stamp}`);
  dropStoreContract('postgres', () => new PostgresDropStore(pool), (p) => `${p}_${stamp}`);
  medalStoreContract('postgres', () => new PostgresMedalStore(pool), (p) => `${p}_${stamp}`);

  // The SAME contracts the memory adapter runs — no weakened hand copies.
  matchStoreContract('postgres', () => new PostgresMatchStore(pool), (p) => `${p}_${stamp}`);
  accountStoreContract('postgres', () => new PostgresAccountStore(pool), (p) => `${p}_${stamp}`);
  commanderStoreContract('postgres', () => new PostgresCommanderStore(pool), (p) => `${p}_${stamp}`);
  receiptStoreContract('postgres', () => new PostgresReceiptStore(pool), (p) => `${p}_${stamp}`);
  userStoreContract('postgres', () => new PostgresUserStore(pool), (p) => `${p}_${stamp}`);
  feedStoreContract('postgres', () => new PostgresAvaFeedStore(pool), (p) => `${p}_${stamp}`);
  announcementStoreContract(
    'postgres',
    () => new PostgresAnnouncementStore(pool),
    (p) => `${p}_${stamp}`,
  );

  it('migrates idempotently', async () => {
    await migrate(pool);
    await migrate(pool); // twice → no error (IF NOT EXISTS)
  });

  it('CORP-7: a challenge and a ready corp from before the formats read as 2 на 2', async () => {
    const id = `legacy_${stamp}`;
    // Rows written by the pre-CORP-7 INSERTs, without the columns the formats added.
    await pool.query(
      `INSERT INTO ava_challenges (id, challenger_corp, target_corp, cost, status, created_at, expires_at)
       VALUES ($1, $2, $3, 100, 'declined', 0, 0)`,
      [id, `${id}_a`, `${id}_b`],
    );
    await pool.query(`INSERT INTO corp_ready (corp_id, since) VALUES ($1, 0)`, [`${id}_a`]);
    try {
      expect((await new PostgresAvaChallengeStore(pool).getChallenge(id))?.format).toBe(2);
      expect(await new PostgresCorpStore(pool).readyFormatsOf(`${id}_a`)).toEqual([2]);
    } finally {
      await pool.query(`DELETE FROM ava_challenges WHERE id = $1`, [id]);
      await pool.query(`DELETE FROM corp_ready WHERE corp_id = $1`, [`${id}_a`]);
    }
  });

  it('CORP-9: a result from before the breakdowns takes its challenge’s format', async () => {
    const id = `legacy9_${stamp}`;
    const [a, b] = [`${id}_a`, `${id}_b`];
    await pool.query(
      `INSERT INTO ava_challenges (id, challenger_corp, target_corp, format, cost, status, created_at, expires_at)
       VALUES ($1, $2, $3, 4, 200, 'ended', 0, 0)`,
      [id, a, b],
    );
    // Written by the pre-CORP-9 INSERT: no format, no breakdown.
    await pool.query(
      `INSERT INTO ava_results (matchup_id, challenger_corp, target_corp, winner_corp, at)
       VALUES ($1, $2, $3, $2, 0)`,
      [id, a, b],
    );
    try {
      const store = new PostgresAvaResultStore(pool);
      expect((await store.get(id))?.format).toBeUndefined();
      await migrate(pool);
      expect(await store.get(id)).toEqual({
        matchupId: id,
        challengerCorp: a,
        targetCorp: b,
        winnerCorp: a,
        at: 0,
        format: 4,
      });
      expect(await store.tallyOf(a)).toEqual([{ opponent: b, format: 4, wins: 1, losses: 0, draws: 0 }]);
    } finally {
      await pool.query(`DELETE FROM ava_results WHERE matchup_id = $1`, [id]);
      await pool.query(`DELETE FROM ava_challenges WHERE id = $1`, [id]);
    }
  });
});
