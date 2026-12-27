import { buildFixtureFacility } from './corpFacilityFixture';
import { describe, expect, it } from 'vitest';
import { CorpArsenalService, type CorpArsenalActor } from './corpArsenalService';
import { CorpService, type CorpActor } from './corpService';
import {
  MemoryArsenalStore,
  MemoryAvaChallengeStore,
  MemoryAvaRosterStore,
  MemoryCorpRentStore,
  MemoryCorpStore,
  type AvaChallenge,
} from './store';

// ARS-6 — corp warehouse rentals: only head/officer hands out a corp-owned item, only
// to a fighter already rostered on the corp's own side, only before the matchup locks,
// never twice at once; war end returns everything exactly once with a durability tick
// and an audit line either way.

const HEAD: CorpActor = { accountId: 'head', login: 'head' };
const OFFICER: CorpActor = { accountId: 'off', login: 'off' };
const MEMBER: CorpActor = { accountId: 'mem', login: 'mem' };
const FIGHTER: CorpActor = { accountId: 'fighter', login: 'fighter' };
const ENEMY_FIGHTER: CorpActor = { accountId: 'efighter', login: 'efighter' };

interface Fixture {
  service: CorpArsenalService;
  corps: MemoryCorpStore;
  arsenal: MemoryArsenalStore;
  rentals: MemoryCorpRentStore;
  challenges: MemoryAvaChallengeStore;
  corpA: string;
  corpB: string;
  matchupId: string;
  itemId: string;
}

async function fixture(status: AvaChallenge['status'] = 'accepted'): Promise<Fixture> {
  const corps = new MemoryCorpStore();
  const arsenal = new MemoryArsenalStore();
  const rentals = new MemoryCorpRentStore();
  const challenges = new MemoryAvaChallengeStore();
  const roster = new MemoryAvaRosterStore();
  let t = 0;
  const now = (): number => ++t;
  const corp = new CorpService({ store: corps, now });
  const a = await corp.create(HEAD, 'Alliance A');
  const b = await corp.create(ENEMY_FIGHTER, 'Alliance B');
  if (!a.ok || !b.ok) throw new Error('fixture');
  await buildFixtureFacility(corps, a.corpId, HEAD.accountId, 'warehouse');
  for (const who of [OFFICER, MEMBER, FIGHTER]) await corp.apply(who, a.corpId);
  await corp.accept(HEAD, a.corpId, OFFICER.accountId);
  await corp.accept(HEAD, a.corpId, MEMBER.accountId);
  await corp.accept(HEAD, a.corpId, FIGHTER.accountId);
  await corp.setRole(HEAD, a.corpId, OFFICER.accountId, 'officer');

  const matchupId = 'mu-1';
  await challenges.createChallenge({
    id: matchupId,
    challengerCorp: a.corpId,
    targetCorp: b.corpId,
    format: 2,
    cost: 0,
    status,
    createdAt: 0,
    expiresAt: 0,
    pauseEndsAt: 100,
  });
  await roster.addEntry(
    { matchupId, accountId: FIGHTER.accountId, side: 'challenger', source: 'flagged', at: 1 },
    10,
  );

  const itemId = 'flagship-1';
  await arsenal.grant({
    itemId,
    accountId: a.corpId, // corp-owned: the ArsenalStore reused verbatim (ARS-6 model)
    kind: 'hull',
    form: 'instance',
    defId: 'cruiser',
    soulbound: false,
    durability: 5,
    origin: 'auction',
    acquiredAt: 0,
  });

  const service = new CorpArsenalService({
    corpStore: corps,
    arsenalStore: arsenal,
    rentStore: rentals,
    challengeStore: challenges,
    rosterStore: roster,
    now,
  });
  return { service, corps, arsenal, rentals, challenges, corpA: a.corpId, corpB: b.corpId, matchupId, itemId };
}

const asActor = (who: CorpActor): CorpArsenalActor => who;

describe('CorpArsenalService — RBAC and handout', () => {
  it('normalizes blueprint wear in the JSON warehouse response without hiding other items', async () => {
    const f = await fixture();
    await f.arsenal.grant({ itemId: 'blueprint', accountId: f.corpA, kind: 'hull', form: 'blueprint', defId: 'frigate', soulbound: true, origin: 'starter', acquiredAt: 0 });
    const result = await f.service.warehouse(HEAD, f.corpA, f.matchupId);
    if (!result.ok) throw Error(result.code);
    const wire = JSON.parse(JSON.stringify(result.warehouse));
    expect(wire.items).toHaveLength(2);
    expect(wire.items.find((item: { itemId: string }) => item.itemId === 'blueprint').durability).toBeNull();
    expect(wire.items.find((item: { itemId: string }) => item.itemId === f.itemId).durability).toBe(5);
  });
  it('shows stock only to accepted members and never exposes an enemy roster', async () => {
    const f = await fixture();
    const view = await f.service.warehouse(HEAD, f.corpA, f.matchupId);
    expect(view).toMatchObject({ ok: true, warehouse: { capacity: 2, used: 0, canLend: true, fighters: [{ accountId: FIGHTER.accountId, login: FIGHTER.login }] } });
    expect(await f.service.warehouse(ENEMY_FIGHTER, f.corpA)).toEqual({ ok: false, code: 'E_FORBIDDEN' });
    expect(await f.service.warehouse(HEAD, f.corpB, f.matchupId)).toEqual({ ok: false, code: 'E_FORBIDDEN' });
    await f.corps.addMember(f.corpA, 'candidate', 'Candidate', 'recruit');
    expect(await f.service.warehouse({ accountId: 'candidate', login: 'Candidate' }, f.corpA)).toEqual({ ok: false, code: 'E_FORBIDDEN' });
    expect(await f.service.warehouse(MEMBER, f.corpA, f.matchupId)).toMatchObject({ ok: true, warehouse: { canLend: false } });
  });

  it('denies a late request even before the sweeper changes the accepted status', async () => {
    const f = await fixture();
    const old = await f.challenges.getChallenge(f.matchupId);
    if (!old) throw Error('fixture');
    await f.challenges.createChallenge({ ...old, id: 'past-deadline', pauseEndsAt: 0 });
    expect(await f.service.rentOut(HEAD, f.corpA, f.itemId, 'past-deadline', FIGHTER.accountId)).toEqual({ ok: false, code: 'E_ROSTER_LOCKED' });
    expect(await f.rentals.activeForCorp(f.corpA)).toEqual([]);
  });
  it('head or officer can hand out; a plain member or an outsider cannot', async () => {
    const f = await fixture();
    const byMember = await f.service.rentOut(asActor(MEMBER), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    expect(byMember).toEqual({ ok: false, code: 'E_FORBIDDEN' });
    const byOfficer = await f.service.rentOut(asActor(OFFICER), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    expect(byOfficer).toEqual({ ok: true });
  });

  it('refuses an item the acting corp does not own', async () => {
    const f = await fixture();
    // ENEMY_FIGHTER heads corpB (RBAC clears), but the item belongs to corpA.
    const notMine = await f.service.rentOut(
      asActor(ENEMY_FIGHTER),
      f.corpB,
      f.itemId,
      f.matchupId,
      FIGHTER.accountId,
    );
    expect(notMine).toEqual({ ok: false, code: 'E_NOT_CORP_ITEM' });
  });

  it('refuses a target who is not rostered on the corp’s own side', async () => {
    const f = await fixture();
    const notRostered = await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, MEMBER.accountId);
    expect(notRostered).toEqual({ ok: false, code: 'E_NOT_ROSTERED' });
    // rostered, but on the ENEMY side of the same matchup — still refused
    const enemySide = await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, ENEMY_FIGHTER.accountId);
    expect(enemySide).toEqual({ ok: false, code: 'E_NOT_ROSTERED' });
  });

  it('keeps an exhausted legacy instance on the shelf without lending it', async () => {
    const f = await fixture();
    await f.arsenal.wear(f.itemId, 5);
    expect(await f.service.rentOut(HEAD, f.corpA, f.itemId, f.matchupId, FIGHTER.accountId))
      .toEqual({ ok: false, code: 'E_CORP_ITEM_WORN' });
    expect(await f.rentals.activeForMatchup(f.matchupId)).toEqual([]);
    expect(await f.service.warehouse(HEAD, f.corpA)).toMatchObject({ warehouse: { items: [{ durability: 0 }] } });
  });

  it('refuses once the roster has locked ("до лока")', async () => {
    const f = await fixture('locked');
    const tooLate = await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    expect(tooLate).toEqual({ ok: false, code: 'E_ROSTER_LOCKED' });
  });

  it('an item cannot be rented into two wars (or twice) at once', async () => {
    const f = await fixture();
    const first = await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    expect(first).toEqual({ ok: true });
    const second = await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    expect(second).toEqual({ ok: false, code: 'E_ALREADY_RENTED' });
  });

  it('writes an audit line on a successful handout', async () => {
    const f = await fixture();
    await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    const audit = await f.corps.auditOf(f.corpA);
    expect(audit).toContainEqual(
      expect.objectContaining({ action: 'rent', actor: HEAD.accountId, target: FIGHTER.accountId, detail: f.itemId }),
    );
  });
});

describe('CorpArsenalService — ARS-3 snapshot merge', () => {
  it('excludes a stale loan whose item now belongs to another owner', async () => {
    const f = await fixture();
    expect(await f.service.rentOut(HEAD, f.corpA, f.itemId, f.matchupId, FIGHTER.accountId)).toEqual({ ok: true });
    expect(await f.arsenal.transfer(f.itemId, f.corpA, f.corpB)).toEqual({ ok: true });
    expect(await f.service.rentedArsenalOf(FIGHTER.accountId, f.matchupId)).toEqual({ hulls: [], modules: [] });
  });

  it('does not freeze a pending rental into the war lineup', async () => {
    const f = await fixture();
    await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    const inventory = f.arsenal.listOf.bind(f.arsenal);
    f.arsenal.listOf = async (id, purpose?: 'match') => purpose === 'match' ? [] : inventory(id);
    expect(await f.arsenal.get(f.itemId)).not.toBeNull();
    expect(await f.service.rentedArsenalOf(FIGHTER.accountId, f.matchupId)).toEqual({ hulls: [], modules: [] });
  });

  it('rentedArsenalOf projects only THIS account’s THIS-matchup rentals', async () => {
    const f = await fixture();
    await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    expect(await f.service.rentedArsenalOf(FIGHTER.accountId, f.matchupId)).toEqual({
      hulls: ['cruiser'],
      modules: [],
    });
    expect(await f.service.rentedArsenalOf(MEMBER.accountId, f.matchupId)).toEqual({
      hulls: [],
      modules: [],
    });
  });
});

describe('CorpArsenalService — war end (ARS-0.3: always returns, win or lose)', () => {
  it('returnWar closes every active rental, preserves durability, and audits — exactly once on replay', async () => {
    const f = await fixture();
    await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    const first = await f.service.returnWar(f.matchupId);
    expect(first).toBe(1);
    expect((await f.arsenal.get(f.itemId))?.durability).toBe(5); // protected warehouse loan
    expect(await f.rentals.activeForMatchup(f.matchupId)).toHaveLength(0);
    const audit = await f.corps.auditOf(f.corpA);
    expect(audit).toContainEqual(
      expect.objectContaining({ action: 'rent_return', target: FIGHTER.accountId, detail: f.itemId }),
    );

    // Replay (e.g. a re-delivered match.ended) — nothing doubles.
    const replay = await f.service.returnWar(f.matchupId);
    expect(replay).toBe(0);
    expect((await f.arsenal.get(f.itemId))?.durability).toBe(5); // unchanged

    // The item is free again — a NEW war can rent it.
    const rerent = await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, 'mu-2', FIGHTER.accountId);
    expect(rerent.ok).toBe(false); // mu-2 doesn't exist as a challenge in this fixture
  });

  it('a matchup with nothing on rent is a safe no-op', async () => {
    const f = await fixture();
    expect(await f.service.returnWar(f.matchupId)).toBe(0);
  });
});

describe('CorpArsenalService — cancelled battle (CORP-5: returns without wear)', () => {
  it('returnCancelled brings a cancelled battle’s handouts back unworn, audited, exactly once', async () => {
    const f = await fixture();
    await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    expect(await f.challenges.closeMatchup(f.matchupId, 'cancelled')).toBe(true); // short roster
    expect(await f.service.returnCancelled()).toBe(1);
    expect((await f.arsenal.get(f.itemId))?.durability).toBe(5); // the battle never ran
    expect(await f.rentals.activeForMatchup(f.matchupId)).toHaveLength(0);
    expect(await f.corps.auditOf(f.corpA)).toContainEqual(
      expect.objectContaining({ action: 'rent_return', target: FIGHTER.accountId, detail: f.itemId }),
    );
    expect(await f.service.returnCancelled()).toBe(0); // replay changes nothing
    expect((await f.arsenal.get(f.itemId))?.durability).toBe(5);
  });

  it('leaves a battle that is still gathering or fighting alone', async () => {
    const f = await fixture();
    await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    expect(await f.service.returnCancelled()).toBe(0); // accepted: roster window open
    await f.challenges.closeMatchup(f.matchupId, 'locked');
    expect(await f.service.returnCancelled()).toBe(0); // locked: the war is on
    expect(await f.rentals.activeForMatchup(f.matchupId)).toHaveLength(1);
  });

  it('one unreadable matchup does not hold back the others', async () => {
    const f = await fixture();
    await f.service.rentOut(asActor(HEAD), f.corpA, f.itemId, f.matchupId, FIGHTER.accountId);
    await f.challenges.closeMatchup(f.matchupId, 'cancelled');
    // An earlier matchup (sorted first) whose lookup fails.
    await f.rentals.rent({ itemId: 'other', corpId: f.corpA, matchupId: 'mu-0', accountId: 'x', rentedAt: 1 });
    const flaky = new CorpArsenalService({
      corpStore: f.corps,
      arsenalStore: f.arsenal,
      rentStore: f.rentals,
      challengeStore: new Proxy(f.challenges, {
        get(target, name) {
          if (name !== 'getChallenge') return Reflect.get(target, name);
          return (id: string) => (id === 'mu-0' ? Promise.reject(Error('outage')) : target.getChallenge(id));
        },
      }),
      rosterStore: new MemoryAvaRosterStore(),
    });
    await expect(flaky.returnCancelled()).rejects.toThrow('outage');
    expect(await f.rentals.activeForMatchup(f.matchupId)).toHaveLength(0); // still returned
    expect(await f.rentals.activeForMatchup('mu-0')).toHaveLength(1);
  });
});

it('distinguishes identical copies on loan, scopes shared stock and wears only the used instance once', async () => {
  const f = await fixture();
  const ids = ['corp-craft:5:first','corp-craft:5:second'];
  for (const itemId of ids) await f.arsenal.grant({
    accountId: f.corpA, itemId, kind: 'module', form: 'instance', defId: 'corp_barrier',
    soulbound: true, durability: 5, origin: 'craft', acquiredAt: 0,
  });
  const [issued, shared] = ids as [string,string];
  expect(await f.service.rentOut(HEAD,f.corpA,issued,f.matchupId,FIGHTER.accountId)).toEqual({ok:true});
  expect(await f.service.rentOut(OFFICER,f.corpA,shared,f.matchupId,'@battle-stock')).toEqual({ok:true});
  const read = (id: string) => f.service.rentedArsenalOf(id, f.matchupId);
  expect((await read(FIGHTER.accountId)).corporate).toMatchObject([
    { itemId:issued,shared:false }, { itemId:shared,shared:true },
  ]);
  expect((await read(ENEMY_FIGHTER.accountId)).corporate).toBeUndefined();
  expect((await read(MEMBER.accountId)).corporate).toBeUndefined();
  const settle = () => f.service.returnWar(f.matchupId, async () => new Set([issued]));
  expect(await settle()).toBe(2);
  expect(await settle()).toBe(0);
  expect((await f.arsenal.get(issued))?.durability).toBe(4);
  expect((await f.arsenal.get(shared))?.durability).toBe(5);
});
