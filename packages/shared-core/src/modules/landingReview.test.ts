/**
 * Замечания Codex на #1409 (MSB-9, высадка штурмом). Здесь — правила боя и флота; подкрепление
 * челноком закреплено рядом со своим модулем (`shuttleDrop.test.ts`), выводок на высадке —
 * в `fleetBrood.test.ts`.
 *
 *  1. Посадка на борт не уводит трюм в минус и не рождает бойцов.
 *  2. Флот на высадке не сливается: трюм заморожен до конца высадки.
 *  3. После захвата ВСЕ враги нового хозяина на земле вступают в новый бой.
 *  4. Мир и продолжение штурма — только берегами завершённого боя; берег без боя остаётся.
 */
import { describe, expect, it } from 'vitest';
import { createKernel } from '../kernel/kernel';
import type { GameModule } from '../kernel/module';
import { ASSAULT_LANDING_HOURS, combatModule } from './combat';
import { orbitalModule } from './orbital';
import { interceptModule } from './intercept';
import { diplomacyModule } from './diplomacy';
import { fleetOpsModule } from './fleetOps';
import { heroModule } from './hero';
import {
  createInitialState,
  type Battle,
  type Fleet,
  type GameState,
  type Planet,
  type Player,
  type UnitStack,
} from '../state/gameState';
import { parseGameData, type GameData } from '../data/schemas';
import { setStance } from '../state/diplomacy';
import type { Action, AdvanceResult, ApplyResult, Context, DomainEvent } from '../action/types';

const data: GameData = parseGameData({
  version: '0.1.0',
  resources: ['metal'],
  units: {
    fighter: { faction: 'x', stats: { attack: 10, defense: 0, speed: 10, hp: 20 }, line: 'front' },
    transport: { faction: 'x', stats: { attack: 1, defense: 0, speed: 10, hp: 20, cargoCapacity: 1 } },
    // Без урона: бой из них кончается ничьей по предохранителю `MAX_COMBAT_ROUNDS`.
    decoy: { faction: 'x', stats: { attack: 0, defense: 0, speed: 10, hp: 20 }, line: 'front' },
    marine: { faction: 'x', domain: 'ground', stats: { attack: 10, defense: 4, speed: 1, hp: 20 } },
    militia: { faction: 'x', domain: 'ground', stats: { attack: 3, defense: 0, speed: 1, hp: 10 } },
    guard: { faction: 'x', domain: 'ground', stats: { attack: 40, defense: 40, speed: 1, hp: 900 } },
    bastion: { faction: 'x', domain: 'ground', stats: { attack: 40, defense: 40, speed: 1, hp: 300 } },
  },
  factions: {},
  heroAbilities: { annihilate: { name: 'Annihilate', type: 'annihilate', cooldownHours: 48, range: 500 } },
  buildings: {},
  events: {},
});
const HOUR = 3_600_000;
const LANDED = ASSAULT_LANDING_HOURS * HOUR;
const ctx = (now: number): Context => ({ now, data });
const stacks = (list: Array<[string, number]>): UnitStack[] => list.map(([unit, count]) => ({ unit, count }));
const seat = (id: string): Player => ({ id, name: id, faction: 'x', status: 'active', resources: {} });
const marines = (list: readonly UnitStack[] | undefined): number =>
  (list ?? []).filter((x) => x.unit === 'marine').reduce((n, x) => n + x.count, 0);

function fleet(id: string, owner: string, units: Array<[string, number]>, landing: UnitStack[]): Fleet {
  return { id, owner, location: 'P', movement: null, units: stacks(units), landing, traits: [], orbit: 'near' };
}
function world(fleets: Fleet[], garrison: Array<[string, number]>, players: string[] = ['p1', 'p2']): GameState {
  const s = createInitialState({ seed: 'land-review', version: { data: '0.1.0', manifest: '1' } });
  const planet: Planet = {
    id: 'P',
    owner: 'p2',
    position: { x: 0, y: 0 },
    resources: {},
    buildings: [],
    garrison: stacks(garrison),
    traits: [],
  };
  return {
    ...s,
    players: Object.fromEntries(players.map((id) => [id, seat(id)])),
    planets: { P: planet },
    fleets: Object.fromEntries(fleets.map((f) => [f.id, f])),
  };
}

// Прилёт без движения: `fleet.arrived` для флота, уже стоящего на узле.
const arrivalModule: GameModule = {
  id: 'test-arrival',
  version: '1.0.0',
  setup(api) {
    api.onAction('arrive', (a, h) => {
      const fleetId = (a.payload as { fleetId: string }).fleetId;
      h.emit('fleet.arrived', { fleetId, at: h.state.fleets[fleetId]?.location });
    });
  },
};
let seq = 0;
const act = (type: string, payload: Record<string, unknown>, playerId = 'p1'): Action => ({
  id: `a:${seq++}`,
  type,
  playerId,
  payload,
  issuedAt: 0,
});
const assault = (fleetId: string, playerId = 'p1') => act('fleet.assault', { fleetId }, playerId);

function okApply(r: ApplyResult) {
  if (!r.ok) throw new Error(`apply failed: ${r.code}`);
  return r;
}
function rej(r: ApplyResult): string {
  if (r.ok) throw new Error('expected rejection, got ok');
  return r.code;
}
function okAdvance(r: AdvanceResult) {
  if (!r.ok) throw new Error(`advance failed: ${r.code}`);
  return r;
}
const payloads = (events: DomainEvent[], type: string) =>
  events.filter((e) => e.type === type).map((e) => e.payload as Record<string, unknown>);

describe('assault orders track changes of control and hostilities', () => {
  const kernel = createKernel([orbitalModule, combatModule, diplomacyModule, fleetOpsModule]);
  const transport = (id: string, owner: string) =>
    fleet(id, owner, [['transport', 1]], [{ unit: 'marine', count: 1, hp: 17 }]);

  it('accepting peace stops the assault and another declaration cannot revive its landing timer', () => {
    const s = world([transport('A', 'p1')], []);
    const started = okApply(kernel.applyAction(s, assault('A'), ctx(0)));
    const declare = (who: string, target: string, stance: string) =>
      act('diplomacy.declare', { target, stance }, who);
    const offer = okApply(kernel.applyAction(started.state, declare('p1', 'p2', 'peace'), ctx(1)));
    expect(offer.state.fleets.A?.assaultLanding?.doneAt).toBe(LANDED);
    const peace = okApply(kernel.applyAction(offer.state, declare('p2', 'p1', 'peace'), ctx(2)));
    const war = okApply(kernel.applyAction(peace.state, declare('p2', 'p1', 'war'), ctx(3)));
    const later = okAdvance(kernel.advanceTo(war.state, ctx(LANDED)));
    expect(later.state.planets.P?.owner).toBe('p2');
    expect(later.state.fleets.A?.landing).toEqual(s.fleets.A?.landing);
    expect(peace.state.fleets.A?.assaultLanding).toBeUndefined();
    expect(payloads(peace.events, 'assault.cancelled')).toEqual([{ fleetId: 'A', planetId: 'P', owner: 'p1' }]);
  });

  it.each(['p1', 'p3'])('an earlier landing by %s releases a later transport when the world becomes friendly', owner => {
    const s = world([transport('A', 'p1'), transport('B', owner)], [], ['p1', 'p2', 'p3']);
    setStance(s, 'p1', 'p3', 'alliance');
    const first = okApply(kernel.applyAction(s, assault('B', owner), ctx(0)));
    const second = okApply(kernel.applyAction(first.state, assault('A'), ctx(HOUR)));
    const captured = okAdvance(kernel.advanceTo(second.state, ctx(LANDED)));
    expect(captured.state.planets.P?.owner).toBe(owner);
    expect(captured.state.fleets.A?.assaultLanding).toBeUndefined();
    expect(payloads(captured.events, 'assault.cancelled')).toEqual([{ fleetId: 'A', planetId: 'P', owner: 'p1' }]);
    expect(captured.state.fleets.A?.landing).toEqual(s.fleets.A?.landing);
    const later = okAdvance(kernel.advanceTo(captured.state, ctx(LANDED + HOUR)));
    expect(payloads(later.events, 'assault.ashore')).toHaveLength(0);
  });

  it.each(['p1', 'p3'])('a living beachhead of %s prevents occupation from orbit even outside a planet', owner => {
    const s = world([transport('A', 'p1')], [], ['p1', 'p2', 'p3']);
    s.planets.P!.kind = 'asteroid';
    s.planets.P!.beachheads = [{ owner, units: [{ unit: 'marine', count: 1, hp: 9 }] }];
    s.fleets.A!.landing = [];
    expect(rej(kernel.applyAction(s, assault('A'), ctx(0)))).toBe('E_NO_TROOPS');
    s.fleets.A!.landing = [{ unit: 'marine', count: 1, hp: 17 }];
    const started = okApply(kernel.applyAction(s, assault('A'), ctx(0)));
    expect(started.state.planets.P?.owner).toBe('p2');
    expect(started.state.fleets.A?.assaultLanding?.doneAt).toBe(LANDED);
    const landed = okAdvance(kernel.advanceTo(started.state, ctx(LANDED)));
    expect(landed.state.planets.P?.owner).toBe('p1');
    if (owner === 'p1') expect(marines(landed.state.planets.P!.garrison)).toBe(2);
    else expect(payloads(landed.events, 'battle.started')).toHaveLength(1);
  });

  it('annihilation ends ground combat without a victory and stops reinforcements still on board', () => {
    const game = createKernel([orbitalModule, combatModule, heroModule]);
    const s = world([transport('A', 'p1'), transport('B', 'p1')], [['militia', 10]]);
    s.heroes = { hero: { id: 'hero', owner: 'p1', alive: true, location: 'P', abilities: ['annihilate'], cooldowns: {} } };
    const first = okApply(game.applyAction(s, assault('A'), ctx(0)));
    const second = okApply(game.applyAction(first.state, assault('B'), ctx(HOUR)));
    const landed = okAdvance(game.advanceTo(second.state, ctx(LANDED)));
    expect(landed.state.planets.P!.beachheads).toHaveLength(1);
    expect(landed.state.fleets.B?.assaultLanding).toBeDefined();
    const cast = act('hero.ability', { heroId: 'hero', abilityId: 'annihilate', target: 'P' });
    const dead = okApply(game.applyAction(landed.state, cast, ctx(LANDED)));
    const later = okAdvance(game.advanceTo(dead.state, ctx(LANDED + 2 * HOUR)));
    expect(later.state.planets.P!.owner).toBeNull();
    expect(later.state.fleets.B?.landing).toEqual(s.fleets.B?.landing);
    expect(dead.state.planets.P!.beachheads).toBeUndefined();
    expect(dead.state.fleets.B?.assaultLanding).toBeUndefined();
    expect(dead.state.battles).toEqual({});
    expect(payloads(dead.events, 'battle.resolved')).toMatchObject([{ end: 'destroyed', winners: [], losers: [] }]);
    expect(payloads(later.events, 'battle.resolved')).toEqual([]);
  });
});

describe('посадка на борт не уводит трюм в минус (замечание Codex на #1409)', () => {
  it('если гарнизон исчез до высадки, свой старый плацдарм остаётся вместе с подкреплением', () => {
    const kernel = createKernel([orbitalModule, combatModule]);
    const a = fleet('A', 'p1', [['fighter', 1]], stacks([['marine', 2]]));
    const st = world([a], [['militia', 1]]);
    const veteran = { unit: 'marine', count: 1, hp: 7, battles: 3 };
    st.planets.P!.beachheads = [{ owner: 'p1', units: [veteran] }];
    const s = structuredClone(okApply(kernel.applyAction(st, assault('A'), ctx(0))).state);
    s.planets.P!.garrison = [];
    const r = okAdvance(kernel.advanceTo(s, ctx(LANDED)));
    expect(payloads(r.events, 'planet.captured')).toHaveLength(1);
    expect(r.state.planets.P!.owner).toBe('p1');
    expect(r.state.planets.P!.beachheads).toBeUndefined();
    expect(r.state.planets.P!.garrison).toContainEqual(veteran);
    expect(marines(r.state.planets.P!.garrison)).toBe(3);
    expect(marines(r.state.fleets.A?.landing)).toBe(0);
  });

  it('при частичном возврате союзников делит здоровье между трюмом и гарнизоном', () => {
    const kernel = createKernel([orbitalModule, combatModule, interceptModule]);
    const a = fleet('A', 'p1', [['fighter', 1]], stacks([['marine', 2]]));
    const c = fleet('C', 'p3', [['transport', 1]], []);
    const st = world([a, c], [['militia', 1]], ['p1', 'p2', 'p3']);
    setStance(st, 'p1', 'p3', 'alliance');
    const s = structuredClone(okApply(kernel.applyAction(st, assault('A'), ctx(0))).state);
    s.planets.P!.garrison = [];
    s.planets.P!.beachheads = [{ owner: 'p3', units: [{ unit: 'guard', count: 2, hp: 1200, shieldHp: 10 }] }];
    const result = okAdvance(kernel.advanceTo(s, ctx(LANDED))).state;
    expect(result.fleets.C!.landing).toMatchObject([{ unit: 'guard', count: 1, hp: 600, shieldHp: 5 }]);
    expect(result.planets.P!.garrison.find(st => st.unit === 'guard')).toMatchObject({ count: 1, hp: 600, shieldHp: 5 });
  });

  it('носитель союзника со свободным трюмом −1 не рождает бойцов при захвате', () => {
    const kernel = createKernel([orbitalModule, combatModule, interceptModule]);
    const a = fleet('A', 'p1', [['fighter', 1]], stacks([['marine', 2]]));
    const c = fleet('C', 'p3', [['fighter', 1]], stacks([['marine', 2]]));
    // Звено в ангаре держит место, а вместимости у носителя нет: свободный трюм −1.
    c.hangar = [{ id: 'sq', units: stacks([['fighter', 1]]) }];
    const st = world([a, c], [['militia', 1]], ['p1', 'p2', 'p3']);
    setStance(st, 'p1', 'p3', 'alliance');
    const one = okApply(kernel.applyAction(st, assault('A'), ctx(0)));
    const two = okApply(kernel.applyAction(one.state, assault('C', 'p3'), ctx(0)));
    const r = okAdvance(kernel.advanceTo(two.state, ctx(LANDED + HOUR)));
    const p = r.state.planets.P!;
    expect(p.owner).toBe('p1');
    // Было 2 + 2 на земле — столько и осталось. Прежде `fit` уходил в −1, и союзник
    // получал на одного бойца больше, чем стоял на берегу.
    expect(marines(p.garrison)).toBe(4);
    expect(marines(r.state.fleets.C?.landing)).toBe(0);
  });
});

describe('флот на высадке не сливается (замечание Codex на #1409)', () => {
  const kernel = createKernel([orbitalModule, combatModule, interceptModule, fleetOpsModule, arrivalModule]);
  const started = () => {
    const a = fleet('A', 'p1', [['fighter', 1]], stacks([['marine', 2]]));
    // Ветераны той же выслуги: слияние усреднило бы их заслугу с заявленными бойцами.
    const b = fleet('B', 'p1', [['fighter', 1]], [{ unit: 'marine', count: 6, damageDealt: 600 }]);
    return okApply(kernel.applyAction(world([a, b], [['militia', 5]]), assault('A'), ctx(0))).state;
  };

  it('приказ слияния в обе стороны отбивается `E_FLEET_BUSY`', () => {
    const s = started();
    expect(s.fleets.A?.assaultLanding).toBeDefined();
    expect(rej(kernel.applyAction(s, act('fleet.merge', { from: 'B', into: 'A' }), ctx(0)))).toBe('E_FLEET_BUSY');
    expect(rej(kernel.applyAction(s, act('fleet.merge', { from: 'A', into: 'B' }), ctx(0)))).toBe('E_FLEET_BUSY');
  });

  it('созревшее намерение слияния ждёт конца высадки и не трогает заявленный трюм', () => {
    const s = structuredClone(started());
    s.fleets.B!.mergeInto = 'A';
    const r = okApply(kernel.applyAction(s, act('arrive', { fleetId: 'B' }), ctx(0)));
    expect(r.state.fleets.B).toBeDefined();
    expect(r.state.fleets.B?.mergeInto).toBe('A');
    expect(r.state.fleets.A?.landing).toEqual(stacks([['marine', 2]]));
  });

  it('высадка кончилась — приостановленное слияние созревает само (замечание Codex на #1415)', () => {
    const s = structuredClone(started());
    s.fleets.B!.mergeInto = 'A';
    const waited = okApply(kernel.applyAction(s, act('arrive', { fleetId: 'B' }), ctx(0))).state;
    expect(waited.fleets.B?.mergeInto).toBe('A');
    const r = okAdvance(kernel.advanceTo(waited, ctx(LANDED)));
    expect(r.state.fleets.B).toBeUndefined();
    expect(r.events.some((e) => e.type === 'fleet.merged')).toBe(true);
  });

  it('бой кончился — приостановленное боем слияние созревает само (замечание Codex на #1416)', () => {
    // Прерванный штурм вступает в бой раньше, чем `assault.interrupted` дойдёт до
    // `fleetOps`, и слияние откладывается ещё раз; будит его теперь `battle.resolved`.
    const a = fleet('A', 'p1', [['fighter', 1]], []);
    const b = { ...fleet('B', 'p1', [['fighter', 3]], []), mergeInto: 'A', battleId: 'b1' };
    const e = { ...fleet('E', 'p2', [['fighter', 1]], []), battleId: 'b1' };
    const st = world([a, b, e], []);
    setStance(st, 'p1', 'p2', 'war');
    const s: GameState = {
      ...st,
      battles: {
        b1: {
          id: 'b1',
          location: 'P',
          phase: 'orbital',
          sides: [
            { ref: { kind: 'fleet', fleetId: 'B' }, owner: 'p1', role: 'attacker' },
            { ref: { kind: 'fleet', fleetId: 'E' }, owner: 'p2', role: 'defender' },
          ],
          round: 0,
        },
      },
      scheduled: [{ id: 'evt:0', at: 0, type: 'combat.tick', payload: { battleId: 'b1' }, seq: 0 }],
      scheduleSeq: 1,
    };
    const r = okAdvance(kernel.advanceTo(s, ctx(4 * HOUR)));
    expect(r.events.some((x) => x.type === 'battle.resolved')).toBe(true);
    expect(r.state.fleets.B).toBeUndefined();
    expect(r.events.some((x) => x.type === 'fleet.merged')).toBe(true);
  });

  // «Разминулись» решает только прибытие (замечание Codex на #1417): конец боя или высадки
  // застаёт догоняющего ещё в пути, и это ещё не промах.
  const chaser = (id: string, into: string): Fleet => ({
    ...fleet(id, 'p1', [['fighter', 1]], []),
    location: null,
    movement: { from: 'Q', to: 'P', departedAt: 0, arrivesAt: 100 * HOUR },
    mergeInto: into,
  });
  const withQ = (st: GameState): GameState => ({
    ...st,
    planets: { ...st.planets, Q: { ...st.planets.P!, id: 'Q', owner: 'p1', garrison: [], position: { x: 100, y: 0 } } },
  });

  it('бой цели кончился, а догоняющий ещё в пути — намерение ждёт его прилёта', () => {
    const b = { ...fleet('B', 'p1', [['fighter', 3]], []), battleId: 'b1' };
    const e = { ...fleet('E', 'p2', [['fighter', 1]], []), battleId: 'b1' };
    const st = withQ(world([chaser('A', 'B'), b, e], []));
    setStance(st, 'p1', 'p2', 'war');
    const s: GameState = {
      ...st,
      battles: {
        b1: {
          id: 'b1',
          location: 'P',
          phase: 'orbital',
          sides: [
            { ref: { kind: 'fleet', fleetId: 'B' }, owner: 'p1', role: 'attacker' },
            { ref: { kind: 'fleet', fleetId: 'E' }, owner: 'p2', role: 'defender' },
          ],
          round: 0,
        },
      },
      scheduled: [{ id: 'evt:0', at: 0, type: 'combat.tick', payload: { battleId: 'b1' }, seq: 0 }],
      scheduleSeq: 1,
    };
    const r = okAdvance(kernel.advanceTo(s, ctx(4 * HOUR)));
    expect(r.events.some((x) => x.type === 'battle.resolved')).toBe(true);
    expect(r.state.fleets.A?.mergeInto).toBe('B');
    // Долетел — намерение созрело.
    const docked = structuredClone(r.state);
    docked.fleets.A = { ...docked.fleets.A!, location: 'P', movement: null };
    const m = okApply(kernel.applyAction(docked, act('arrive', { fleetId: 'A' }), ctx(4 * HOUR)));
    expect(m.state.fleets.A).toBeUndefined();
    expect(m.events.some((x) => x.type === 'fleet.merged')).toBe(true);
  });

  it('ничья на дороге сняла марш догоняющего — намерение снимается: прилёта не будет', () => {
    // `settleMarch` после ничьей марш не возобновляет: флот остаётся, где его застал бой, и
    // `fleet.arrived` для него уже не придёт (замечание Codex на #1418).
    const a: Fleet = { ...fleet('A', 'p1', [['decoy', 1]], []), battleId: 'b1', resume: { to: 'Q' }, mergeInto: 'B' };
    const e = { ...fleet('E', 'p2', [['decoy', 1]], []), battleId: 'b1' };
    const b = { ...fleet('B', 'p1', [['fighter', 1]], []), location: 'Q' };
    const st = withQ(world([a, b, e], []));
    setStance(st, 'p1', 'p2', 'war');
    const s: GameState = {
      ...st,
      battles: {
        b1: {
          id: 'b1',
          location: 'P',
          phase: 'orbital',
          sides: [
            { ref: { kind: 'fleet', fleetId: 'A' }, owner: 'p1', role: 'attacker' },
            { ref: { kind: 'fleet', fleetId: 'E' }, owner: 'p2', role: 'defender' },
          ],
          round: 0,
        },
      },
      scheduled: [{ id: 'evt:0', at: 0, type: 'combat.tick', payload: { battleId: 'b1' }, seq: 0 }],
      scheduleSeq: 1,
    };
    const r = okAdvance(kernel.advanceTo(s, ctx(250 * HOUR)));
    const end = r.events.find((x) => x.type === 'battle.resolved');
    expect((end?.payload as { end?: string } | undefined)?.end).toBe('stalemate');
    expect(r.state.fleets.A?.movement).toBeNull();
    expect(r.state.fleets.A?.mergeInto).toBeUndefined();
  });

  it('высадка цели кончилась, а догоняющий ещё в пути — намерение ждёт его прилёта', () => {
    const s = withQ(structuredClone(started()));
    s.fleets.C = chaser('C', 'A');
    const r = okAdvance(kernel.advanceTo(s, ctx(LANDED)));
    expect(r.events.some((x) => x.type === 'assault.landed')).toBe(true);
    expect(r.state.fleets.C?.mergeInto).toBe('A');
  });
});

/**
 * Мир `P` хозяина `p0` под штурмом. Бой собран прямо в состоянии (как в
 * `combatJointAssault.test.ts`); берега `idle` стоят на земле БЕЗ боя — так остаётся плацдарм
 * после перемирия или ничьей.
 */
function siege(
  garrison: Array<[string, number]>,
  fighting: Array<[string, Array<[string, number]>]>,
  idle: Array<[string, Array<[string, number]>]>,
  idleFirst: boolean,
): GameState {
  const s = createInitialState({ seed: 'land-review-siege', version: { data: '0.1.0', manifest: '1' } });
  const owners = ['p0', ...fighting.map(([o]) => o), ...idle.map(([o]) => o)];
  const shore = (list: typeof fighting) => list.map(([owner, units]) => ({ owner, units: stacks(units) }));
  const planet: Planet = {
    id: 'P',
    owner: 'p0',
    position: { x: 0, y: 0 },
    resources: {},
    buildings: [],
    garrison: stacks(garrison),
    traits: [],
    beachheads: idleFirst ? [...shore(idle), ...shore(fighting)] : [...shore(fighting), ...shore(idle)],
  };
  const sides: Battle['sides'] = fighting.map(([owner]) => ({
    ref: { kind: 'beachhead' as const, planetId: 'P', owner },
    owner,
    role: 'attacker' as const,
  }));
  sides.push({ ref: { kind: 'garrison', planetId: 'P' }, owner: 'p0', role: 'defender' });
  const out: GameState = {
    ...s,
    players: Object.fromEntries(owners.map((id) => [id, seat(id)])),
    planets: { P: planet },
    battles: { b1: { id: 'b1', location: 'P', phase: 'ground', sides, round: 0 } },
    scheduled: [{ id: 'evt:0', at: 0, type: 'combat.tick', payload: { battleId: 'b1' }, seq: 0 }],
    scheduleSeq: 1,
  };
  // Штурмующие этого боя воюют с хозяином и не воюют между собой.
  for (const [o] of fighting) setStance(out, o, 'p0', 'war');
  for (let i = 0; i < owners.length; i++)
    for (let j = i + 1; j < owners.length; j++)
      if (owners[i] !== 'p0') setStance(out, owners[i]!, owners[j]!, 'peace');
  // Берега без боя — после перемирия с хозяином.
  for (const [o] of idle) setStance(out, o, 'p0', 'peace');
  return out;
}
const siegeKernel = createKernel([combatModule, diplomacyModule]);
function run(s: GameState) {
  return okAdvance(siegeKernel.advanceTo(s, ctx(400 * HOUR)));
}

describe('захват и продолжение штурма — берегами завершённого боя (замечания Codex на #1409)', () => {
  it('берег без боя мир не получает, даже стоя в списке первым', () => {
    const s = siege([['marine', 1]], [['p1', [['marine', 6]]]], [['p3', [['marine', 2]]]], true);
    const r = run(s);
    expect(r.state.planets.P?.owner).toBe('p1');
  });

  it('возврат после перемирия не забирает первенство у десанта, продолжавшего штурм', () => {
    const s = siege([['militia', 1]], [['p1', [['marine', 6]]]], [['p3', [['marine', 2]]]], true);
    setStance(s, 'p3', 'p0', 'war');
    s.fleets.A = fleet('A', 'p3', [['transport', 1]], stacks([['marine', 1]]));
    // Подкрепление к старому плацдарму успевает раньше следующего залпа p1.
    s.battles.b1!.sides[0]!.nextAttackAt = LANDED + 1;
    s.scheduled[0]!.at = LANDED + 1;
    const started = okApply(siegeKernel.applyAction(s, assault('A', 'p3'), ctx(0)));
    const r = run(started.state);
    expect(payloads(r.events, 'battle.joined').map(p => p.owner)).toEqual(['p3']);
    expect(payloads(r.events, 'planet.captured').map(p => p.owner)).toEqual(['p1']);
    expect(r.state.planets.P!.owner).toBe('p1');
    expect(marines(r.state.planets.P!.garrison)).toBe(6);
  });

  it('гарнизон жив, один берег выбит — бой продолжают уцелевшие берега этого боя', () => {
    // Расклад из `combatJointAssault`: p1 падает первым, p2 переживает обмен и дожимает мир.
    const s = siege(
      [['bastion', 1]],
      [
        ['p1', [['marine', 1]]],
        ['p2', [['marine', 20]]],
      ],
      [['p3', [['marine', 2]]]],
      true,
    );
    const r = run(s);
    expect(r.state.planets.P?.owner).toBe('p2');
    expect(payloads(r.events, 'battle.started').map((p) => p.attacker)).not.toContain('p3');
  });

  it('берега боя выбиты — берег без боя остаётся на земле и в бой не втягивается', () => {
    const s = siege([['guard', 3]], [['p1', [['marine', 1]]]], [['p3', [['marine', 2]]]], true);
    const r = run(s);
    expect(r.state.planets.P?.owner).toBe('p0');
    expect(r.state.planets.P?.beachheads?.map((b) => b.owner)).toEqual(['p3']);
    expect(payloads(r.events, 'battle.started')).toEqual([]);
  });

  it('после захвата в бою ВСЕ враги нового хозяина на земле вступают в новый бой', () => {
    const s = siege([['marine', 1]], [['p1', [['marine', 6]]]], [
      ['p3', [['guard', 1]]],
      ['p4', [['guard', 1]]],
    ], false);
    // Берега без боя мирны с прежним хозяином, но воюют с новым.
    setStance(s, 'p3', 'p1', 'war');
    setStance(s, 'p4', 'p1', 'war');
    const r = run(s);
    expect(payloads(r.events, 'battle.started').map((p) => [p.attacker, p.defender])).toContainEqual(['p3', 'p1']);
    expect(payloads(r.events, 'battle.joined').map((p) => p.owner)).toContain('p4');
  });
});

describe('гарнизон пал за время высадки (замечание Codex на #1409)', () => {
  it('десант берёт мир, и ВСЕ враги нового хозяина на земле продолжают штурм', () => {
    const kernel = createKernel([orbitalModule, combatModule, interceptModule, diplomacyModule]);
    const a = fleet('A', 'p1', [['fighter', 1]], stacks([['marine', 2]]));
    const st = world([a], [['militia', 5]], ['p1', 'p2', 'p3', 'p4']);
    const started = okApply(kernel.applyAction(st, assault('A'), ctx(0)));
    const s = structuredClone(started.state);
    s.planets.P!.garrison = []; // скажем, добит обстрелом
    s.planets.P!.beachheads = [
      { owner: 'p3', units: stacks([['guard', 1]]) },
      { owner: 'p4', units: stacks([['guard', 1]]) },
    ];
    for (const o of ['p3', 'p4']) {
      setStance(s, o, 'p2', 'peace');
      setStance(s, o, 'p1', 'war');
    }
    setStance(s, 'p3', 'p4', 'peace');
    const r = okAdvance(kernel.advanceTo(s, ctx(LANDED)));
    // Мир сперва берёт десант; дальше его могут и отбить — важен первый захват.
    expect(payloads(r.events, 'planet.captured')[0]?.owner).toBe('p1');
    expect(payloads(r.events, 'battle.started').map((p) => p.attacker)).toEqual(['p3']);
    expect(payloads(r.events, 'battle.joined').map((p) => p.owner)).toEqual(['p4']);
  });
});
