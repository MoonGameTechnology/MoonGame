import { admitSeat } from './joinSeat';
import { officialRewardPolicy } from './matchRewardPolicy';
import { loadMetaEconomyCatalog } from './metaEconomyCatalog';
import type { MetaEconomyAccount } from '@void/protocol';
import { describe, expect, it, vi } from 'vitest';
import {
  fullCatalogArsenal,
  initializeOrdinaryArsenal,
  syncAccountArsenal,
} from './mainGameArsenal';
import { createDevMatch, loadShippedData } from './scenario';
import { MemoryAccountStore, MemoryArsenalStore } from './store';
import { InMemoryRoomRegistry } from './roomRegistry';
import { grantStarterArsenal } from './arsenal';
import type { Action, ArsenalItem } from '@void/shared-core';

const data = loadShippedData();
const starter = [{ kind: 'hull' as const, defId: 'cruiser' }];

/** A human has claimed `green`: like the hosts' join, the claim's sync swaps the bot's
 *  full catalog for the account's own arsenal before the player can build anything. */
async function fixture(
  options: {
    id?: string;
    legacy?: boolean;
    persist?: () => Promise<void>;
    actionRateMax?: number;
  } = {},
) {
  const initial = structuredClone(createDevMatch(data, { time: 1000, now: () => 1000 }).state);
  initial.players.green!.resources.microelectronics = 10;
  initial.players.green!.resources.energy = 100; // BAL-3: ships cost energy too
  const room = createDevMatch(data, {
    id: options.id ?? 'ordinary',
    time: 1000,
    now: () => 1000,
    initialState: options.legacy ? initial : initializeOrdinaryArsenal(initial, data),
    persist: options.persist,
    actionRateMax: options.actionRateMax,
  });
  const arsenal = new MemoryArsenalStore();
  await grantStarterArsenal(arsenal, 'account', starter, 0);
  const accounts = new MemoryAccountStore();
  await accounts.resolveSeat(room.id, 'Pilot', ['green']);
  const registry = new InMemoryRoomRegistry([room]);
  const deps = {
    accountId: 'account',
    login: 'Pilot',
    arsenal,
    accounts,
    registry,
    isOrdinary: () => true,
    retryDelaysMs: [] as number[],
  };
  if (!options.legacy) expect(await syncAccountArsenal(deps)).toBe(1);
  return { room, deps };
}

async function grantModule(arsenal: MemoryArsenalStore): Promise<void> {
  await arsenal.grant({
    itemId: 'crafted',
    accountId: 'account',
    kind: 'module',
    form: 'instance',
    defId: 'targeting_array',
    soulbound: false,
    origin: 'craft',
    acquiredAt: 1,
  });
}

const build = (id: string): Action => ({
  id,
  type: 'unit.build',
  playerId: 'green',
  issuedAt: 1000,
  payload: { planetId: 'home_green', unit: 'cruiser', modules: ['targeting_array'] },
});

describe('ordinary match arsenal integration', () => {
  it('seats every claimable place with the full catalog, leaving NPCs, fleets and its input alone', () => {
    const initial = structuredClone(
      createDevMatch(data, { players: ['green', 'red', 'blue'] }).state,
    );
    initial.players.red!.npc = 'pirate';
    initial.players.blue!.ai = true;
    const before = structuredClone(initial);
    const next = initializeOrdinaryArsenal(initial, data);
    const full = fullCatalogArsenal(data);
    expect(initial).toEqual(before);
    expect(next.players.green!.arsenal).toEqual(full);
    expect(next.players.blue!.arsenal).toEqual(full);
    expect(next.players.red!.arsenal).toBeUndefined();
    expect(next.fleets).toEqual(initial.fleets);
    const heroes = Object.values(next.heroes!).filter(hero => hero.owner === 'green');
    expect(heroes.map(hero => hero.archetype).sort()).toEqual(['commander', 'ravager', 'scientist', 'vanguard', 'warden']);
    expect(heroes.every(hero => hero.stars === 1 && hero.equipped?.length === 1)).toBe(true);
    next.players.green!.arsenal!.hulls.push('other');
    expect(next.players.blue!.arsenal).toEqual(full);
  });

  // «Широкий старт» (решение владельца 2026-10-15): бот строит всё, что построил бы без
  // арсенала. Полный каталог — это ровно то, о чём спрашивает гейт ядра: каждый
  // не наземный корпус и каждый модуль.
  it('the full catalog covers everything the ownership gate can refuse', () => {
    const full = fullCatalogArsenal(data);
    const ships = Object.entries(data.units).filter(([, u]) => u.domain !== 'ground');
    expect(full.hulls).toEqual(ships.map(([id]) => id).sort());
    expect(full.modules).toEqual(Object.keys(data.modules).sort());
    expect(full.hulls).toEqual(expect.arrayContaining(['bomber', 'heavy_striker']));
    expect(full.modules).toEqual(expect.arrayContaining(['siege_platform', 'targeting_array']));
  });

  it('a claim trades the bot catalog for the account arsenal; the other seat stays a free bot', async () => {
    const { room } = await fixture();
    expect(room.state.players.green!.arsenal).toEqual({ hulls: ['cruiser'], modules: [] });
    expect(room.state.players.red!.arsenal).toEqual(fullCatalogArsenal(data));
  });

  it('unlocks a crafted module for the next build without modifying existing ships', async () => {
    const { room, deps } = await fixture({ persist: async () => undefined });
    expect(await room.submitServerAction('green', build('before-grant'))).toMatchObject({
      ok: false,
      code: 'E_NOT_OWNED',
    });
    const fleets = structuredClone(room.state.fleets);
    await grantModule(deps.arsenal);
    expect(await syncAccountArsenal(deps)).toBe(1);
    expect(room.state.players.green!.arsenal!.modules).toEqual(['targeting_array']);
    expect(room.state.fleets).toEqual(fleets);
    const sequence = room.sequence;
    expect(await syncAccountArsenal(deps)).toBe(0);
    expect(room.sequence).toBe(sequence);
    expect(await room.submitServerAction('green', build('after-grant'))).toEqual({ ok: true });
  });

  it('leaves historical unrestricted matches and excluded corporate snapshots intact', async () => {
    const legacy = await fixture({ legacy: true });
    await grantModule(legacy.deps.arsenal);
    expect(await syncAccountArsenal(legacy.deps)).toBe(0);
    expect(legacy.room.state.players.green!.arsenal).toBeUndefined();
    const corporate = await fixture();
    await grantModule(corporate.deps.arsenal);
    expect(await syncAccountArsenal({ ...corporate.deps, isOrdinary: async () => false })).toBe(0);
    expect(corporate.room.state.players.green!.arsenal!.modules).toEqual([]);
    expect(await syncAccountArsenal({ ...corporate.deps, login: 'Unseated' })).toBe(0);
  });

  describe.each(['select', 'sell'] as const)('%s an upgraded copy', (change) => {
    it.each<Partial<ArsenalItem>>([
      { grade: 3 },
      { rarity: 'unique' },
      { grade: 3, rarity: 'unique' },
    ])('refreshes values even when the owned catalog stays the same: %j', async (upgrade) => {
      const { room, deps } = await fixture();
      await grantModule(deps.arsenal);
      const base = (await deps.arsenal.get('crafted'))!;
      await deps.arsenal.grant({ ...base, ...upgrade, itemId: 'upgraded' });
      expect(await syncAccountArsenal(deps)).toBe(1);
      expect(room.state.players.green!.arsenal).toEqual({
        hulls: ['cruiser'],
        modules: ['targeting_array'],
        ...(upgrade.grade ? { stars: { targeting_array: upgrade.grade } } : {}),
        ...(upgrade.rarity ? { rarity: { targeting_array: upgrade.rarity } } : {}),
      });
      const sequence = room.sequence;
      expect(await syncAccountArsenal(deps)).toBe(0);
      expect(room.sequence).toBe(sequence);
      const fleets = structuredClone(room.state.fleets);
      if (change === 'select') {
        expect(await deps.arsenal.update({ ...base, preferred: true })).toBe(true);
      } else {
        expect(await deps.arsenal.transfer('upgraded', 'account', 'buyer')).toEqual({ ok: true });
      }
      expect(await syncAccountArsenal(deps)).toBe(1);
      expect(room.state.players.green!.arsenal).toEqual({
        hulls: ['cruiser'], modules: ['targeting_array'],
      });
      expect(room.state.fleets).toEqual(fleets);
      expect(await syncAccountArsenal(deps)).toBe(0);
    });
  });

  it('does not claim a failed durable sync succeeded, and permits a later retry', async () => {
    let fail = false;
    const { room, deps } = await fixture({
      persist: async () => {
        if (fail) throw Error('storage unavailable');
      },
    });
    fail = true;
    await grantModule(deps.arsenal);
    await expect(syncAccountArsenal(deps)).rejects.toThrow(/^E_/);
    expect(room.state.players.green!.arsenal!.modules).toEqual([]);
    fail = false;
    expect(await syncAccountArsenal(deps)).toBe(1);
    expect(room.state.players.green!.arsenal!.modules).toEqual(['targeting_array']);
  });

  it('retries a transient storage failure instead of leaving the old snapshot', async () => {
    let failures = 0;
    const { room, deps } = await fixture({
      persist: async () => {
        if (failures > 0) {
          failures--;
          throw Error('storage unavailable');
        }
      },
    });
    await grantModule(deps.arsenal);
    failures = 2;
    const waits: number[] = [];
    expect(
      await syncAccountArsenal({
        ...deps,
        retryDelaysMs: [5, 7, 9],
        sleep: async (ms) => {
          waits.push(ms);
        },
      }),
    ).toBe(1);
    expect(waits).toEqual([5, 7]);
    expect(room.state.players.green!.arsenal!.modules).toEqual(['targeting_array']);
  });

  // Ревью #1670 (подтверждено): отзыв делил лимит приказов с игроком. Упёрся в лимит и тут
  // же продал модуль — синхронизация получала отказ, и проданное строилось дальше.
  it('a revoke lands even when the player has used up their own order budget', async () => {
    const { room, deps } = await fixture({ persist: async () => undefined, actionRateMax: 2 });
    await grantModule(deps.arsenal);
    expect(await syncAccountArsenal(deps)).toBe(1);
    const order = (id: string): Action => ({
      ...build(id),
      payload: { planetId: 'home_green', unit: 'cruiser' },
    });
    await room.submitServerAction('green', order('spend-1'));
    await room.submitServerAction('green', order('spend-2'));
    expect(await room.submitServerAction('green', order('spend-3'))).toMatchObject({
      ok: false,
      code: 'E_RATE_LIMIT',
    });
    const items = await deps.arsenal.listOf('account');
    deps.arsenal.listOf = async () => items.filter((item) => item.defId !== 'targeting_array');
    expect(await syncAccountArsenal(deps)).toBe(1);
    expect(room.state.players.green!.arsenal!.modules).toEqual([]);
  });

  it('one failing room does not keep the account’s other matches on the old snapshot', async () => {
    let fail = false;
    const first = await fixture({
      persist: async () => {
        if (fail) throw Error('storage unavailable');
      },
    });
    const { room: other } = await fixture({ id: 'second' });
    await first.deps.accounts.resolveSeat('second', 'Pilot', ['green']);
    const registry = new InMemoryRoomRegistry([first.room, other]);
    fail = true;
    await grantModule(first.deps.arsenal);
    await expect(syncAccountArsenal({ ...first.deps, registry })).rejects.toThrow('E_UNAVAILABLE');
    expect(other.state.players.green!.arsenal!.modules).toEqual(['targeting_array']);
  });

  it('refreshes a pending grant once without requiring a reconnect', async () => {
    const { room, deps } = await fixture();
    const list = deps.arsenal.listOf.bind(deps.arsenal);
    let reads = 0;
    deps.arsenal.listOf = async (id, purpose?: 'match', notify?: () => void) => {
      expect(purpose).toBe('match');
      if (++reads <= 2) notify?.();
      return list(id);
    };
    vi.useFakeTimers();
    try {
      await syncAccountArsenal(deps);
      await syncAccountArsenal(deps);
      await grantModule(deps.arsenal);
      expect(room.state.players.green!.arsenal!.modules).toEqual([]);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(reads).toBe(3);
      expect(room.state.players.green!.arsenal!.modules).toEqual(['targeting_array']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('serializes inventory reads so a delayed old sync cannot erase a newer grant', async () => {
    const { room, deps } = await fixture();
    const list = deps.arsenal.listOf.bind(deps.arsenal);
    let release!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reading!: () => void;
    const started = new Promise<void>((resolve) => {
      reading = resolve;
    });
    let reads = 0;
    deps.arsenal.listOf = async (accountId) => {
      const snapshot = await list(accountId);
      if (reads++ === 0) {
        reading();
        await pending;
      }
      return snapshot;
    };
    const old = syncAccountArsenal(deps);
    await started;
    await grantModule(deps.arsenal);
    const fresh = syncAccountArsenal(deps);
    release();
    await Promise.all([old, fresh]);
    expect(room.state.players.green!.arsenal!.modules).toEqual(['targeting_array']);
  });
});

it.each([true, false])('applies the account skill preset against the room catalogue (card supported: %s)', async supported => {
  const catalogue = structuredClone(data);
  if (!supported) delete catalogue.heroAbilities.pursuit;
  const clock = { time: 1000, now: () => 1000 };
  const initial = initializeOrdinaryArsenal(createDevMatch(catalogue, clock).state, catalogue);
  const room = createDevMatch(catalogue, { ...clock, initialState: initial });
  const result = await room.submitServerAction('green', {
    id: 'skill-seat', playerId: 'green', type: 'seat.claim', issuedAt: room.state.time,
    payload: { pursuitRank: 4, heroPresets: { vanguard: ['pursuit'] }, heroStars: { vanguard: 2 } },
  });
  expect(result).toMatchObject({ ok: true });
  const hero = Object.values(room.state.heroes!).find(h => h.owner === 'green' && h.archetype === 'vanguard')!;
  expect(hero.pursuitRank).toBe(supported ? 4 : undefined);
  expect(hero.equipped?.includes('pursuit')).toBe(supported);
});


it.each([2, 1, 0] as const)('pins account skill ranks on admission under card policy %i', async version => {
  const enabled = version > 0;
  const clock = { time: 1000, now: () => 1000 };
  const initial = initializeOrdinaryArsenal(createDevMatch(data, clock).state, data);
  initial.players.green!.resources.microelectronics = 100;
  initial.players.green!.resources.credits = 1000;
  const basePolicy = officialRewardPolicy(loadMetaEconomyCatalog(data).finalMatch, 1, enabled);
  const policy = version === 1 && basePolicy ? { ...basePolicy, heroSkillCards: version } : basePolicy;
  const room = createDevMatch(data, { ...clock, initialState: initial, matchRewardPolicy: policy });
  const account: MetaEconomyAccount = { materials: [], season: {}, cosmetics: [], counters: {}, operations: {}, itemSources: {},
    skillRanks: { scan: 2, recall: 1, annihilate: 4, corridor: 3, rally_beacon: 3, vanguard_impulse: 4 } };
  const join = (returning = false) => admitSeat({
    matchId: room.id, room, reserved: false, release: async () => {},
    claim: { ok: true, playerId: 'green', claim: returning ? null : {} },
    scientistAccount: async () => account, heroStars: async () => ({ commander: 3, vanguard: 2, ravager: 2 }),
    heroPresets: async () => ({ vanguard: ['scan'], commander: ['scan', 'recall'] }),
  });
  expect(await join()).toMatchObject({ ok: true });
  const hero = (archetype: string) => Object.values(room.state.heroes!).find(h => h.owner === 'green' && h.archetype === archetype)!;
  expect(hero('vanguard').equipped?.includes('scan')).toBe(enabled);
  expect(hero('commander').equipped).toContain('scan');
  expect(hero('commander').equipped?.includes('recall')).toBe(enabled);
  expect(hero('ravager').equipped).toContain('annihilate');
  expect(hero('ravager').skillRanks?.annihilate).toBe(version === 2 ? 4 : undefined);
  expect(hero('commander').skillRanks?.rally_beacon).toBe(version === 2 ? 3 : undefined);
  expect(hero('vanguard').skillRanks?.vanguard_impulse).toBe(version === 2 ? 4 : undefined);
  expect(hero('commander').skillRanks?.vanguard_impulse).toBeUndefined();
  expect(hero('ravager').passives).not.toContain('rally_beacon');
  expect(hero('vanguard').equipped?.filter(id => id === 'vanguard_impulse')).toHaveLength(1);
  account.skillRanks!.scan = 4;
  expect(await join(true)).toMatchObject({ok:true});
  expect(hero('commander').skillRanks?.scan).toBe(enabled ? 2 : undefined);
  expect((await room.submitServerAction('green', {id:'handover', type:'seat.kick', playerId:'green', issuedAt:room.state.time, payload:{}})).ok).toBe(true);
  expect(hero('vanguard').abilities).not.toContain('scan');
  expect(hero('commander').abilities).toContain('scan');
  expect(hero('commander').skillRanks).toBeUndefined();
});

it('reserves the native slot for a new official account before its first card', async () => {
  const clock = { time: 1000, now: () => 1000 };
  const initial = initializeOrdinaryArsenal(createDevMatch(data, clock).state, data);
  const matchRewardPolicy = officialRewardPolicy(loadMetaEconomyCatalog(data).finalMatch, 1);
  const room = createDevMatch(data, { ...clock, initialState: initial, matchRewardPolicy });
  const result = await admitSeat({
    matchId: room.id, room, reserved: false, release: async () => {},
    claim: { ok: true, playerId: 'green', claim: {} }, scientistAccount: async () => ({
      materials: [], season: {}, cosmetics: [], counters: {}, operations: {}, itemSources: {},
    }),
    heroStars: async () => ({ commander: 2 }), heroPresets: async () => ({ commander: ['rally'] }),
  });
  expect(result).toMatchObject({ ok: true });
  const commander = Object.values(room.state.heroes!).find(h => h.owner === 'green' && h.archetype === 'commander')!;
  expect(commander.skillRanks).toBeUndefined();
  expect(commander.equipped).toEqual(['rally_beacon', 'rally']);
  const change = (type: string, id: string) => room.submitServerAction('green', {
    id: type + id, playerId: 'green', type, issuedAt: room.state.time, payload: { heroId: commander.id, abilityId: id },
  });
  expect(await change('hero.equip', 'scan')).toMatchObject({ ok: false, code: 'E_NO_SLOTS' });
  expect(await change('hero.unequip', 'rally_beacon')).toMatchObject({ ok: false, code: 'E_NO_ABILITY' });
});
