/**
 * МИНА — НЕПОДВИЖНЫЙ ОТРЯД СРЕДИ ДРУГИХ ПРАВИЛ (SM-3.6, решение владельца 2026-09-30).
 *
 * `minefield.test.ts` держит сам подрыв. Здесь — как мина живёт рядом с боем, захватом,
 * приказами флота и челноками:
 *
 * 1. встреча с миной — не бой: боя нет, флот летит дальше;
 * 2. мина захвату не мешает;
 * 3. «Атака» по мине — подрыв по атакующему; сама мина не атакует;
 * 4. челноки уничтожают мину ударом по корпусу и не теряют ни одной машины — и ракетную
 *    мину тоже (SM-3.7a: «сбивают только ПРО и челноки»);
 * 5. мину нельзя слить, разделить и сдвинуть.
 */
import { describe, expect, it } from 'vitest';
import { createKernel } from '../kernel/kernel';
import type { GameModule } from '../kernel/module';
import { movementModule } from './movement';
import { interceptModule } from './intercept';
import { combatModule } from './combat';
import { minefieldModule } from './minefield';
import { captureOnArrivalModule } from './captureOnArrival';
import { fleetOpsModule } from './fleetOps';
import { shuttleModule } from './shuttle';
import { constructionModule } from './construction';
import { createInitialState, type Fleet, type GameState, type Planet, type Player } from '../state/gameState';
import { parseGameData, type GameData } from '../data/schemas';
import type { Action, Context, DomainEvent } from '../action/types';

const data: GameData = parseGameData({
  version: '0.1.0',
  resources: ['metal'],
  units: {
    ship: { faction: 'x', domain: 'space', stats: { attack: 5, defense: 5, speed: 5, hp: 10 } },
    carrier: { faction: 'x', domain: 'space', stats: { attack: 5, defense: 5, speed: 5, hp: 10, cargoCapacity: 1 } },
    mine: {
      faction: 'neutral',
      domain: 'space',
      stats: { attack: 0, defense: 0, speed: 0, hp: 20 },
      signature: 0.1,
      traits: ['immobile', 'issued', 'mine'],
    },
    bomber: {
      faction: 'x',
      domain: 'space',
      traits: ['shuttle'],
      stats: { attack: 20, defense: 4, speed: 100, hp: 16, strikeRange: 180 },
    },
    missile: {
      faction: 'neutral',
      domain: 'space',
      stats: { hp: 12, attack: 0, defense: 0, speed: 0 },
      traits: ['immobile', 'issued', 'missile'],
    },
    // Корабль с зональным ПВО: радиус по умолчанию (120), залп 60.
    flak: { faction: 'x', domain: 'space', stats: { attack: 1, defense: 1, speed: 5, hp: 10, pointDefense: 60 } },
    // SM-3.7a: ракетная мина — тоже мина-отряд, у неё свой юнит.
    rocket_mine: {
      faction: 'neutral',
      domain: 'space',
      stats: { attack: 0, defense: 0, speed: 0, hp: 20 },
      signature: 0.1,
      traits: ['immobile', 'issued', 'mine', 'rocketMine'],
    },
  },
  modules: {
    mine_layer: { name: 'Mine Layer', slot: 'utility', tag: 'vertical', effects: { stats: { mineCharge: 3, mineHit: 0.2 } } },
    rocket_mine_layer: {
      name: 'Rocket Mine',
      slot: 'utility',
      tag: 'horizontal',
      rarity: 'legendary',
      rocketMine: {
        armHours: 0.25, cooldownHours: 1, scanHours: 1 / 60, maxActive: 6, radarRange: 120, radarLevel: 3,
        sightRange: 24, detectionRange: 24, speed: 240, minFlightHours: 1 / 60, damage: 80,
        blastRadius: 10, mineSignature: 0.1, cost: { metal: 40 },
      },
    },
  },
  factions: {},
  buildings: {
    spaceport: { name: 'Spaceport', cost: {}, buildTimeHours: 0, hp: 30, shuttleBay: 12 },
  },
  sectorKinds: { planet: { name: 'Planet', capturable: true } },
  events: {},
});

const HOUR = 3_600_000;
const ctx = (now: number): Context => ({ now, data });
const player = (id: string): Player => ({ id, name: id, faction: 'x', status: 'active', resources: {} });

function planet(id: string, x: number, links: string[], owner: string | null = null): Planet {
  return { id, owner, position: { x, y: 0 }, links, resources: {}, buildings: [], garrison: [], traits: [] };
}
function ships(id: string, owner: string, location: string | null, count = 10): Fleet {
  return { id, owner, location, movement: null, units: [{ unit: 'ship', count }], landing: [], traits: [], battleId: null };
}
function mine(at: { location: string } | { edge: { from: string; to: string; t: number } }, count = 3): Fleet {
  return {
    id: 'MINE',
    owner: 'p1',
    location: 'location' in at ? at.location : null,
    ...('edge' in at ? { edge: at.edge } : {}),
    movement: null,
    units: [{ unit: 'mine', count, modules: ['mine_layer'] }],
    landing: [],
    traits: [],
    battleId: null,
  };
}
function world(fleets: Fleet[]): GameState {
  const s = createInitialState({ seed: 'sm36', version: { data: '0.1.0', manifest: '1' } });
  return {
    ...s,
    players: { p1: player('p1'), p2: player('p2') },
    planets: { N: planet('N', 0, ['M']), M: planet('M', 100, ['N', 'K']), K: planet('K', 200, ['M']) },
    fleets: Object.fromEntries(fleets.map((f) => [f.id, f])),
    battles: {},
    heroes: {},
    diplomacy: { 'p1|p2': 'war' },
  };
}

const rules = createKernel([movementModule, interceptModule, combatModule, minefieldModule, captureOnArrivalModule, fleetOpsModule]);
let seq = 0;
const act = (type: string, playerId: string, payload: unknown): Action => ({ id: `a:${seq++}`, type, playerId, payload, issuedAt: 0 });
function apply(s: GameState, a: Action) {
  const r = rules.applyAction(s, a, ctx(s.time));
  if (!r.ok) throw new Error(r.code);
  return r;
}
function advance(s: GameState, now: number): { state: GameState; events: DomainEvent[] } {
  const r = rules.advanceTo(s, ctx(now));
  if (!r.ok) throw new Error(r.code);
  expect(r.failures).toEqual([]);
  return { state: r.state, events: r.events };
}

describe('встреча с миной — не бой: боя нет, флот летит дальше', () => {
  it('на дороге: подрыв в точке мины, флот доходит до цели', () => {
    const s0 = world([ships('E', 'p2', 'N'), mine({ edge: { from: 'N', to: 'M', t: 0.5 } })]);
    const moving = apply(s0, act('fleet.move', 'p2', { fleetId: 'E', to: 'M' })).state;
    const { state, events } = advance(moving, moving.fleets.E!.movement!.arrivesAt);
    expect(events.map((e) => e.type)).toContain('mines.triggered');
    expect(events.map((e) => e.type)).not.toContain('battle.started');
    expect(state.fleets.E).toMatchObject({ location: 'M', battleId: null });
    expect(state.fleets.E!.units[0]!.count).toBe(8);
  });

  it('транзитом через узел с миной: подрыв, а маршрут идёт дальше', () => {
    const s0 = world([ships('E', 'p2', 'N'), mine({ location: 'M' })]);
    const moving = apply(s0, act('fleet.move', 'p2', { fleetId: 'E', to: 'K' })).state;
    const { state, events } = advance(moving, moving.time + 200 * HOUR);
    expect(events.map((e) => e.type)).toContain('mines.triggered');
    expect(events.map((e) => e.type)).not.toContain('battle.started');
    expect(state.fleets.E!.location).toBe('K');
  });

  it('стоящая рядом с миной вражеская эскадра в бой с ней не вступает и при объявлении войны', () => {
    // Объявление войны сцепляет стоящих рядом (CMB-5) — с миной сцепки нет.
    const warNotice: GameModule = {
      id: 'war-notice',
      version: '1.0.0',
      setup(api) {
        api.onAction('test.war', (_a, h) => h.emit('diplomacy.changed', { a: 'p1', b: 'p2', stance: 'war' }));
      },
    };
    const k = createKernel([movementModule, interceptModule, combatModule, minefieldModule, warNotice]);
    const s0 = world([ships('E', 'p2', 'M'), mine({ location: 'M' })]);
    const r = k.applyAction(s0, act('test.war', 'p2', {}), ctx(0));
    if (!r.ok) throw new Error(r.code);
    expect(r.state.battles).toEqual({});
    expect(r.events.map((e) => e.type)).not.toContain('mines.triggered');
  });
});

describe('мина захвату не мешает', () => {
  it('флот входит на ничейный мир с чужой миной — мир взят', () => {
    const s0 = world([ships('E', 'p2', 'N'), mine({ location: 'M' })]);
    s0.planets.M!.kind = 'asteroid';
    const moving = apply(s0, act('fleet.move', 'p2', { fleetId: 'E', to: 'M' })).state;
    const { state } = advance(moving, moving.fleets.E!.movement!.arrivesAt);
    expect(state.planets.M!.owner).toBe('p2');
  });
});

describe('потеря носителей вне боевого залпа', () => {
  const k = createKernel([movementModule, interceptModule, combatModule, minefieldModule, fleetOpsModule, shuttleModule]);

  it.each([
    ['mine', 10, 10, 8],
    ['retreat', 10, 10, 6],
    // Fractional hull from upgraded armour must not leave a phantom carrier and bay.
    ['mine', 5, 150.2, 4],
    ['retreat', 25, 148.16, 15],
  ] as const)('потери носителей и ангара при %s, %i × %f HP', (kind, count, hp, survivors) => {
    const config = structuredClone(data);
    config.units.carrier!.stats.hp = hp;
    config.units.carrier!.stats.shield = 10;
    const context = { now: 0, data: config };
    const fleet = ships('E', 'p2', 'M');
    fleet.units = [{ unit: 'carrier', count, shieldHp: count * 5 }];
    fleet.hangar = [{ id: 'bombers', units: [{ unit: 'bomber', count }], readyAt: HOUR }];
    const target = kind === 'mine' ? mine({ location: 'M' }) : ships('F', 'p1', 'M');
    const fight = k.applyAction(world([fleet, target]), act('fleet.engage', 'p2', { fleetId: 'E', targetId: target.id }), context);
    if (!fight.ok) throw new Error(fight.code);
    const result = kind === 'mine' ? fight : k.applyAction(fight.state, act('fleet.retreat', 'p2', { fleetId: 'E', to: 'N' }), context);
    if (!result.ok) throw new Error(result.code);
    const stack = result.state.fleets.E!.units[0]!;
    expect(stack.count).toBe(survivors);
    expect(stack.hp).toBeCloseTo(survivors * hp, 10);
    expect(stack.hp).toBeLessThanOrEqual(survivors * hp);
    expect(stack.shieldHp).toBe(kind === 'mine' ? count * 5 : count * 3);
    expect(result.state.fleets.E!.hangar).toEqual([{ id: 'bombers', units: [{ unit: 'bomber', count: survivors }], readyAt: HOUR }]);
    expect(result.events.filter(e => e.type === 'shuttle.lost')).toMatchObject([
      { payload: { baseId: 'E', owner: 'p2', count: count - survivors } },
    ]);
    const next = k.advanceTo(result.state, { ...context, now: 1 });
    if (!next.ok) throw new Error(next.code);
    expect(next.events.some(e => e.type === 'shuttle.lost')).toBe(false);
  });
});

describe('«Атака» по мине — подрыв по атакующему; мина не атакует', () => {
  it('атаковать мину на своём узле: подрыв, боя нет', () => {
    const s0 = world([ships('E', 'p2', 'M'), mine({ location: 'M' })]);
    const r = apply(s0, act('fleet.engage', 'p2', { fleetId: 'E', targetId: 'MINE' }));
    expect(r.events.map((e) => e.type)).toEqual(expect.arrayContaining(['mine.contact', 'mines.triggered']));
    expect(r.state.battles).toEqual({});
    expect(r.state.fleets.E!.units[0]!.count).toBe(8);
    expect(r.state.fleets.MINE!.units[0]!.count).toBe(2);
  });

  it('мина приказом не атакует', () => {
    const s0 = world([ships('E', 'p2', 'M'), mine({ location: 'M' })]);
    const r = rules.applyAction(s0, act('fleet.engage', 'p1', { fleetId: 'MINE', targetId: 'E' }), ctx(0));
    expect(r.ok ? 'ok' : r.code).toBe('E_MINE_PASSIVE');
  });
});

describe('мину нельзя слить, разделить и сдвинуть', () => {
  it('слияние, раскол и приказ на движение — отказы', () => {
    const s0 = world([ships('F', 'p1', 'M'), mine({ location: 'M' }, 3)]);
    const code = (a: Action): string => {
      const r = rules.applyAction(s0, a, ctx(0));
      return r.ok ? 'ok' : r.code;
    };
    expect(code(act('fleet.merge', 'p1', { from: 'F', into: 'MINE' }))).toBe('E_EMPLACEMENT');
    expect(code(act('fleet.split', 'p1', { fleetId: 'MINE', take: [{ unit: 'mine', count: 1 }] }))).toBe('E_EMPLACEMENT');
    expect(code(act('fleet.move', 'p1', { fleetId: 'MINE', to: 'N' }))).toBe('E_FLEET_IMMOBILE');
  });
});

describe('челноки уничтожают мину безопасно', () => {
  it('удар бомбардировщиков снимает мину по корпусу, ни одна машина не сбита', () => {
    // Свой флот рядом — иначе чужую мину не видно, и приказ удара её не найдёт (ревью #1411).
    const s0 = world([mine({ location: 'M' }, 3), ships('SCOUT', 'p1', 'M', 1)]);
    s0.fleets.MINE!.owner = 'p2';
    s0.planets.N = { ...s0.planets.N!, owner: 'p1', buildings: [{ type: 'spaceport', level: 1, hp: 30 }],
      hangar: [{ id: 'sq:b', units: [{ unit: 'bomber', count: 3 }] }] };
    const strikeKernel: GameModule[] = [constructionModule, shuttleModule];
    const k = createKernel(strikeKernel);
    const applied = k.applyAction(s0, act('shuttle.strike', 'p1', { planetId: 'N', squadronId: 'sq:b', targetFleetId: 'MINE' }), ctx(0));
    if (!applied.ok) throw new Error(applied.code);
    const done = k.advanceTo(applied.state, ctx(3 * HOUR));
    if (!done.ok) throw new Error(done.code);
    expect(done.state.fleets.MINE).toBeUndefined(); // 3 × 20 огня = 60 = 3 мины × 20 корпуса
    const back = (done.state.planets.N!.hangar ?? []).reduce((n, sq) => n + sq.units.reduce((m, u) => m + u.count, 0), 0);
    expect(back).toBe(3);
    expect(done.events.some((e) => e.type === 'shuttle.repelled')).toBe(false);
    // Мина уходит отработавшей, со своей строкой обеим сторонам: «☠️ флот уничтожен»
    // читался бы её хозяину потерей флота, которой не было.
    expect(done.events).toContainEqual({
      type: 'fleet.destroyed',
      payload: { fleetId: 'MINE', owner: 'p2', spent: true },
    });
    expect(done.events).toContainEqual({
      type: 'shuttle.mineCleared',
      payload: { owner: 'p1', playerId: 'p2', mineId: 'MINE' },
    });
  });

  it('ракетную мину на дороге — тем же ударом и тоже без потерь (SM-3.7a)', () => {
    // Ракетная мина стоит только на дороге; свой флот рядом — иначе её не видно (24).
    const rocket: Fleet = {
      id: 'ROCKET',
      owner: 'p2',
      location: null,
      edge: { from: 'N', to: 'M', t: 0.5 },
      movement: null,
      units: [{ unit: 'rocket_mine', count: 1, modules: ['rocket_mine_layer'] }],
      landing: [],
      traits: [],
      battleId: null,
    };
    const scout: Fleet = { ...ships('SCOUT', 'p1', null, 1), edge: { from: 'N', to: 'M', t: 0.6 } };
    const s0 = world([rocket, scout]);
    s0.planets.N = { ...s0.planets.N!, owner: 'p1', buildings: [{ type: 'spaceport', level: 1, hp: 30 }],
      hangar: [{ id: 'sq:b', units: [{ unit: 'bomber', count: 3 }] }] };
    const k = createKernel([constructionModule, shuttleModule]);
    const applied = k.applyAction(s0, act('shuttle.strike', 'p1', { planetId: 'N', squadronId: 'sq:b', targetFleetId: 'ROCKET' }), ctx(0));
    if (!applied.ok) throw new Error(applied.code);
    const done = k.advanceTo(applied.state, ctx(3 * HOUR));
    if (!done.ok) throw new Error(done.code);
    expect(done.state.fleets.ROCKET).toBeUndefined();
    const back = (done.state.planets.N!.hangar ?? []).reduce((n, sq) => n + sq.units.reduce((m, u) => m + u.count, 0), 0);
    expect(back).toBe(3);
  });
});

describe('зональное ПВО бьёт чужую мину в радиусе (решение владельца 2026-10-13)', () => {
  const pd = createKernel([shuttleModule]);
  const flak = (id: string, owner: string, location: string): Fleet => ({
    ...ships(id, owner, location, 1),
    units: [{ unit: 'flak', count: 1 }],
  });
  const step = (s0: GameState, minutes = 60) => {
    const r = pd.advanceTo(s0, ctx(minutes * HOUR / 60));
    if (!r.ok) throw new Error(r.code);
    return r;
  };

  it('видимую вражескую мину залп снимает: отработавшей, своей строкой и убийством', () => {
    const s0 = world([mine({ location: 'M' }, 3), flak('FLAK', 'p2', 'M')]);
    const r = step(s0);
    expect(r.state.fleets.MINE).toBeUndefined(); // 60 = 3 заряда × 20 корпуса
    expect(r.events).toContainEqual({
      type: 'fleet.destroyed',
      payload: { fleetId: 'MINE', owner: 'p1', spent: true },
    });
    expect(r.events).toContainEqual({
      type: 'pd.mineCleared',
      payload: { owner: 'p2', playerId: 'p1', mineId: 'MINE' },
    });
    // Убийство засчитывается: `unit.died` с тем, чей огонь её снял.
    expect(r.events).toContainEqual(
      expect.objectContaining({ type: 'unit.died', payload: expect.objectContaining({ unit: 'mine', killedBy: 'p2' }) }),
    );
    expect(r.state.fleets.FLAK!.pdCooldownUntil).toBeGreaterThan(0);
    // Залп по одним минам не заводит в состоянии список вылетов.
    expect(r.state.strikes).toBeUndefined();
  });

  it('залпа мало — мина теряет заряды, но стоит', () => {
    const s0 = world([mine({ location: 'M' }, 6), flak('FLAK', 'p2', 'M')]);
    const r = step(s0, 1);
    expect(r.state.fleets.MINE?.units[0]?.count).toBe(3);
    expect(r.events.map((e) => e.type)).not.toContain('pd.mineCleared');
  });

  it('невидимую мину ПВО не находит: в радиусе 120, но дальше обзора 24', () => {
    const s0 = world([mine({ location: 'M' }, 3), flak('FLAK', 'p2', 'N')]); // 100 до мины
    const r = step(s0);
    expect(r.state.fleets.MINE?.units[0]?.count).toBe(3);
    expect(r.state.fleets.FLAK!.pdCooldownUntil).toBeUndefined();
  });

  it('недобитую мину добивают по расписанию: следующий залп — в конце перезарядки', () => {
    // 9 зарядов × 20 = 180 корпуса — три залпа по 60. Без игроков время идёт от события к
    // событию: без `pd.reload` второй залп случился бы один раз за весь следующий час.
    const s0 = world([mine({ location: 'M' }, 9), flak('FLAK', 'p2', 'M')]);
    const first = step(s0, 1);
    expect(first.state.fleets.MINE?.units[0]?.count).toBe(6);
    expect(first.state.scheduled.map((e) => e.type)).toContain('pd.reload');
    const second = step(first.state, 21);
    expect(second.state.fleets.MINE?.units[0]?.count).toBe(3);
    expect(step(second.state, 40).state.fleets.MINE?.units[0]?.count).toBe(3);
    const r = step(second.state, 41);
    expect(r.state.fleets.MINE).toBeUndefined();
    expect(step(s0, 41).state.fleets).toEqual(r.state.fleets);
    expect(r.state.scheduled.map((e) => e.type)).not.toContain('pd.reload');
  });

  it.each([1, 24, 3600])('при ×%i залп первой минуты опережает одновременный подрыв на дороге', timeScale => {
    const k = createKernel([movementModule, interceptModule, minefieldModule, shuttleModule]);
    const ship = flak('FLAK', 'p2', 'N');
    const fast = { ...data, units: { ...data.units, flak: {
      ...data.units.flak!, stats: { ...data.units.flak!.stats, speed: 60 },
    } } };
    const context = (now: number) => ({ data: fast, now, config: { timeScale } });
    const s = world([ship, mine({ edge: { from: 'N', to: 'M', t: 0.01 } })]);
    // Первая единица пути из 100 пройдена ровно за минуту. При ×3600 это 16⅔ мс.
    const moved = k.applyAction(s, act('fleet.move', 'p2', { fleetId: 'FLAK', to: 'M' }), context(0));
    if (!moved.ok) throw new Error(moved.code);
    const minute = HOUR / timeScale / 60;
    const before = k.advanceTo(moved.state, context(Math.ceil(minute) - 1));
    if (!before.ok) throw new Error(before.code);
    expect(before.state.fleets.MINE!.units[0]!.count).toBe(3);
    for (const start of [moved.state, JSON.parse(JSON.stringify(before.state))]) {
      const r = k.advanceTo(start, context(Math.ceil(minute) + 1));
      if (!r.ok) throw new Error(r.code);
      expect(r.failures).toEqual([]);
      expect(r.events.map(e => e.type)).not.toContain('mines.triggered');
      expect(r.events.filter(e => e.type === 'pd.mineCleared')).toHaveLength(1);
      expect(r.state.fleets.FLAK!.units[0]!.hp).toBeUndefined();
    }
  });

  it('летящий разведчик открывает мину для стоящего корабля только с расстояния обнаружения', () => {
    const scout = ships('scout', 'p2', null, 1);
    scout.movement = { from: 'N', to: 'M', departedAt: 0, arrivesAt: HOUR };
    const s = world([mine({ location: 'M' }, 3), flak('FLAK', 'p2', 'N'), scout]);
    // Дистанция до мины 100, обзор 24. На 45-й минуте ещё 25, на 46-й уже меньше 24.
    const early = step(s, 45);
    expect(early.state.fleets.MINE?.units[0]?.count).toBe(3);
    const hit = step(early.state, 46);
    expect(hit.state.fleets.MINE).toBeUndefined();
    expect(step(s).state.fleets.FLAK!.pdCooldownUntil).toBe(66 * HOUR / 60);
  });

  it('видимая мина не вызывает преждевременный залп по первой волне между поисками ПВО', () => {
    const s = world([mine({ location: 'M' }, 3), flak('FLAK', 'p2', 'M')]);
    // Вторая волна входит в радиус за 30 с. К первой минуте в зоне обе волны и мина.
    s.strikes = [100, 230].map(x => ({
      id: 'wave:' + x, owner: 'p1', squadronId: 'sq:' + x, base: { kind: 'planet', id: 'N' },
      target: { kind: 'point' }, leg: 'out', units: [{ unit: 'bomber', count: 4 }],
      at: { x, y: 0 }, to: { x: 100, y: 0 }, departedAt: 0, arrivesAt: HOUR / 10,
    }));
    const first = pd.advanceTo(s, ctx(1000));
    if (!first.ok) throw Error(first.code);
    expect(first.state.fleets.FLAK!.pdCooldownUntil).toBeUndefined();
    for (const start of [s, first.state]) {
      const r = pd.advanceTo(start, ctx(HOUR / 60));
      if (!r.ok) throw Error(r.code);
      expect(r.events.filter(e => e.type === 'pd.fired').map(e => e.payload))
        .toMatchObject([{ damage: 20, downed: 1 }, { damage: 20, downed: 1 }]);
      expect(r.state.fleets.MINE?.units[0]?.count).toBe(2);
      expect(r.state.fleets.FLAK!.pdCooldownUntil).toBe(HOUR * 21 / 60);
    }
  });

  it('пока рядом враждебная ракета, мина ждёт: перезарядка остаётся для ракеты', () => {
    const missile: Fleet = {
      ...ships('MSL', 'p1', null, 1),
      units: [{ unit: 'missile', count: 1 }],
      flight: { from: { x: 0, y: 0 }, to: { x: 200, y: 0 }, departedAt: 0, arrivesAt: 10 * HOUR },
    };
    const s0 = world([mine({ location: 'M' }, 3), flak('FLAK', 'p2', 'M'), missile]);
    const r = step(s0);
    expect(r.state.fleets.MINE?.units[0]?.count).toBe(3);
    expect(r.state.fleets.FLAK!.pdCooldownUntil).toBeUndefined();
  });

  it('мину не врага не трогает', () => {
    const s0 = { ...world([mine({ location: 'M' }, 3), flak('FLAK', 'p2', 'M')]), diplomacy: { 'p1|p2': 'peace' as const } };
    const r = step(s0);
    expect(r.state.fleets.MINE?.units[0]?.count).toBe(3);
  });
});
