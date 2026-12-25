import { afterEach, describe, expect, it, vi } from 'vitest';
import { SYSTEM_BOT_ROSTER } from '../../packages/server/src/botRoster';
import type { Action, GameState } from '../../packages/shared-core/src/index';
import {
  buildBuilding,
  buildUnit,
  moveFleet,
  retreatFleet,
  splitFleet,
} from '../../decisions/actions';
import { botAcceptsOffer, botBehaviorOrders, botStyle, BOT_STYLES } from './botBehavior';
import { defensiveBotOrder, botFrontier } from './botFrontier';
import * as ai from './ai';
import { newGame, START_CANDIDATES, kernel, ctx } from './game';
import { atWeakTurn } from './weakTurnFixture';
import { networkSeats } from './matchSetup';

afterEach(() => vi.restoreAllMocks());

function scenario(): GameState {
  const state = newGame({
    seats: [
      { id: 'p1', name: 'A', faction: 'azure', start: START_CANDIDATES[0]!, ai: true },
      { id: 'p2', name: 'B', faction: 'crimson', start: START_CANDIDATES[1]!, ai: true },
    ],
  });
  state.players.p2!.resources = {
    credits: 6000,
    metal: 9000,
    food: 800,
    energy: 800,
    microelectronics: 400,
  };
  // The expansionist has a combat fleet ready to move, while a staffed home
  // garrison lets the industrialist spend its surplus on the economy instead.
  for (const fleet of Object.values(state.fleets)) {
    if (fleet.owner !== 'p2') continue;
    fleet.units = [{ unit: 'cruiser', count: 2 }];
    // Both cruiser holds are full, so settlement can depart without another loading turn.
    fleet.landing = [{ unit: 'militia', count: 10 }];
  }
  for (const planet of Object.values(state.planets)) {
    if (planet.owner === null) planet.garrison = [];
    if (planet.owner === 'p2') planet.garrison = [{ unit: 'militia', count: 20 }];
  }
  return atWeakTurn(state, 'full');
}

const shape = (groups: Action[][]): unknown =>
  groups.map((group) => group.map(({ type, payload }) => ({ type, payload })));

describe('permanent bot strategies', () => {
  it('gives personalities distinct, stable negotiation policies without bypassing diplomacy', () => {
    const state = scenario();
    expect(botAcceptsOffer(state, 'p2', 'p1', 0, 'pact')).toBe(false);
    expect(botAcceptsOffer(state, 'p2', 'p1', 1, 'pact')).toBe(true);
    expect(botAcceptsOffer(state, 'p2', 'p1', 2, 'peace')).toBe(true);
    state.diplomacy = { ...(state.diplomacy ?? {}), 'p1|p2': 'war' };
    expect(botAcceptsOffer(state, 'p2', 'p1', 2, 'pact')).toBe(false);
    expect(botAcceptsOffer(state, 'p2', 'missing', 1, 'peace')).toBe(false);
    state.diplomacy['p1|p2'] = 'peace';
    expect(botAcceptsOffer(state, 'p2', 'p1', 2, 'pact')).toBe(true);
    state.match.scores.p1 = { controlledPlanets: 1, fleets: 0, units: 0, total: 10 };
    state.match.scores.p2 = { controlledPlanets: 1, fleets: 0, units: 0, total: 20 };
    expect(botAcceptsOffer(state, 'p2', 'p1', 0, 'peace')).toBe(true);
    expect(botAcceptsOffer(state, 'p2', 'p1', 3, 'peace')).toBe(false);
    state.match.scores.p1.total = 20;
    expect(botAcceptsOffer(state, 'p2', 'p1', 0, 'peace')).toBe(true);
    expect(botAcceptsOffer(state, 'p2', 'p1', 3, 'peace')).toBe(false);
  });

  it('assigns all three strategies from the permanent seed independently of seat or restart', () => {
    const styles = SYSTEM_BOT_ROSTER.map((bot) => botStyle(bot.seed));
    expect(new Set(styles)).toEqual(new Set(BOT_STYLES));
    for (const bot of SYSTEM_BOT_ROSTER)
      expect(botStyle(JSON.parse(JSON.stringify(bot)).seed)).toBe(botStyle(bot.seed));
    for (const invalid of [-1, 0.5, Number.NaN, 0x1_0000_0000])
      expect(() => botStyle(invalid)).toThrow('E_BOT_SEED');
  });

  it('settles free land with every personality and preserves the economic budget', () => {
    const state = scenario();
    const expansion = botBehaviorOrders(state, 'p2', 0);
    const defense = botBehaviorOrders(state, 'p2', 1);
    const economy = botBehaviorOrders(state, 'p2', 2);
    const moves = expansion.flat().filter((a) => a.type === 'fleet.move');
    expect(moves.length).toBeGreaterThan(0);
    expect(defense.flat().some((a) => a.type === 'fleet.move')).toBe(true);
    expect(economy.flat().some((a) => a.type === 'fleet.move')).toBe(true);
    expect(defense.flat().some((a) => a.type === 'unit.build')).toBe(true);
    expect(economy.flat().some((a) => a.type === 'unit.build')).toBe(false);
    const investment = economy.flat().find((a) => a.type === 'building.construct');
    expect(investment).toBeDefined();
    expect(shape(defense)).not.toEqual(shape(economy));
    // These are the ordinary legal intentions, still judged by the real kernel.
    for (const action of [moves[0]!, investment!]) {
      const result = kernel.applyAction(state, action, ctx(state.time));
      expect(result.ok, result.ok ? '' : result.code).toBe(true);
    }
  });

  it('retains complete retreat/course and split/course pairs during economic filtering', () => {
    const state = scenario();
    const home = Object.values(state.planets).find((p) => p.owner === 'p2')!;
    const fleet = Object.values(state.fleets).find((f) => f.owner === 'p2')!;
    const [dest] = botFrontier(state, 'p2', home.id, fleet.id).values();
    const retreat = [retreatFleet('p2', fleet.id), moveFleet('p2', fleet.id, dest!)];
    const split = [
      splitFleet('p2', fleet.id, [{ unit: 'frigate', count: 1 }]),
      moveFleet('p2', fleet.id, dest!),
    ];
    vi.spyOn(ai, 'aiOrders').mockReturnValue([
      ...retreat,
      ...split,
      buildUnit('p2', home.id, 'cruiser'),
      buildBuilding('p2', home.id, 'refinery'),
    ]);
    const groups = botBehaviorOrders(state, 'p2', 2);
    expect(groups.slice(0, 2)).toEqual([retreat, split]);
    expect(groups.flat().some((a) => a.type === 'unit.build')).toBe(false);
    expect(groups.at(-1)![0]!.type).toBe('building.construct');
  });

  it('keeps basic garrison replacement and lifts economic military restraint at war', () => {
    const state = scenario();
    const home = Object.values(state.planets).find((p) => p.owner === 'p2')!;
    home.garrison = [];
    const ground = buildUnit('p2', home.id, 'militia', 2);
    const navy = buildUnit('p2', home.id, 'cruiser');
    vi.spyOn(ai, 'aiOrders').mockReturnValue([ground, navy]);
    expect(botBehaviorOrders(state, 'p2', 2)).toEqual([[ground]]);
    state.diplomacy = { ...(state.diplomacy ?? {}), 'p1|p2': 'war' };
    expect(botBehaviorOrders(state, 'p2', 2)).toEqual([[ground]]);
    state.players.p1!.seated = true;
    expect(botBehaviorOrders(state, 'p2', 2)).toEqual([[ground], [navy]]);
  });

  it('holds position when players own the remaining frontier, in peace and in war', () => {
    const state = scenario();
    for (const planet of Object.values(state.planets)) if (!planet.owner) planet.owner = 'p1';
    state.players.p1!.seated = true;
    for (const stance of ['peace', 'war'] as const) {
      state.diplomacy = { ...state.diplomacy, 'p1|p2': stance };
      for (const seed of [0, 1, 2]) {
        const orders = botBehaviorOrders(state, 'p2', seed).flat();
        const hostile = [
          'diplomacy.declare',
          'fleet.assault',
          'fleet.bombard',
          'fleet.engage',
          'shuttle.strike',
          'rocket.launch',
        ];
        expect(orders.filter((a) => hostile.includes(a.type) || a.type === 'fleet.move')).toEqual(
          [],
        );
      }
    }
  });

  it('holds a threatened home and engages the intruder there', () => {
    const state = scenario();
    const defender = Object.values(state.fleets).find((f) => f.owner === 'p2')!;
    const invader = Object.values(state.fleets).find((f) => f.owner === 'p1')!;
    invader.location = defender.location;
    invader.units = [{ unit: 'scout', count: 1 }];
    state.diplomacy = { ...state.diplomacy, 'p1|p2': 'war' };
    for (const seed of [0, 1, 2]) {
      const orders = botBehaviorOrders(state, 'p2', seed).flat();
      expect(orders).toContainEqual(
        expect.objectContaining({
          type: 'fleet.engage',
          payload: { fleetId: defender.id, targetId: invader.id },
        }),
      );
      expect(
        orders.some(
          (a) =>
            a.type === 'fleet.move' && (a.payload as { fleetId?: string }).fleetId === defender.id,
        ),
      ).toBe(false);
    }
  });

  it('drops queued orders when a rival occupies or claims a neutral destination, even at war', () => {
    const state = scenario();
    const fleet = Object.values(state.fleets).find((f) => f.owner === 'p2')!;
    const rival = Object.values(state.fleets).find((f) => f.owner === 'p1')!;
    const [target] = botFrontier(state, 'p2', fleet.location!, fleet.id).values();
    const order = moveFleet('p2', fleet.id, target!);
    expect(defensiveBotOrder(state, order)).toBe(true);
    state.diplomacy = { ...state.diplomacy, 'p1|p2': 'war' };
    rival.location = target!;
    expect(defensiveBotOrder(state, order)).toBe(false);
    expect([...botFrontier(state, 'p2', fleet.location!, fleet.id).values()]).not.toContain(target);
    rival.location = null;
    rival.movement = { from: fleet.location!, to: target!, departedAt: 0, arrivesAt: 1000 };
    expect(defensiveBotOrder(state, order)).toBe(false);
    rival.movement = null;
    state.planets[target!]!.owner = 'p1';
    expect(defensiveBotOrder(state, order)).toBe(false);
    fleet.location = target!;
    expect(defensiveBotOrder(state, { ...order, type: 'fleet.assault' })).toBe(false);
  });

  it.each([['ffa-20', 7, 100, 'buy'], ['ffa-50', 17, 1000, 'sell']] as const)(
    'limits competing public orders when the bot roster trades in the same direction on %s',
    (mapId, count, food, side) => {
      let state = newGame({ mapId, seats: networkSeats('ffa', mapId), seed: 'market-roster' });
      const seats = Array.from({ length: count }, (_, i) => 'p' + (i + 2));
      for (const seat of seats) {
        const player = state.players[seat]!;
        player.seated = true;
        Object.assign(player.resources, { credits: 4000, metal: 2000, food, energy: 200, microelectronics: 40 });
      }
      for (const seat of seats) {
        const actions = botBehaviorOrders(state, seat, 2).flat().filter(a => a.type.startsWith('market.'));
        expect(actions.length).toBeLessThanOrEqual(1);
        for (const action of actions) {
          const result = kernel.applyAction(state, action, ctx(state.time, state));
          if (!result.ok) throw Error(result.code);
          state = result.state;
        }
      }
      expect(state.market).toHaveLength(2);
      expect(new Set(state.market!.map(lot => lot.owner)).size).toBe(2);
      for (const lot of state.market!) expect(lot).toMatchObject({ side, resource: 'food' });
    },
  );

  it.each(['ffa-20', 'ffa-50'] as const)(
    'settles from a normal scout start on %s using legal orders',
    (mapId) => {
      let state = newGame({ mapId, seats: networkSeats('ffa', mapId), seed: 'frontier-test' });
      const seat = 'p2';
      state.players[seat]!.seated = true;
      const owned = () => Object.values(state.planets).filter((p) => p.owner === seat);
      const start = owned().length;
      const otherHomes = Object.values(state.planets)
        .filter((p) => p.owner && p.owner !== seat)
        .map((p) => [p.id, p.owner] as const);
      for (let hour = 2; hour <= 144 && owned().length === start; hour += 2) {
        const context = ctx(hour * 3_600_000, state);
        const advanced = kernel.advanceTo(state, context);
        if (!advanced.ok) throw Error(advanced.code);
        state = advanced.state;
        for (const group of botBehaviorOrders(state, seat, 2)) {
          if (
            !group.every((a) => defensiveBotOrder(state, a, context.config)) ||
            kernel.canApplyAll(state, group, context) !== null
          )
            continue;
          for (const action of group) {
            const applied = kernel.applyAction(state, action, context);
            if (!applied.ok) throw Error(applied.code);
            state = applied.state;
          }
        }
      }
      expect(owned().length).toBeGreaterThan(start);
      for (const [id, owner] of otherHomes) expect(state.planets[id]!.owner).toBe(owner);
    },
  );

  it('keeps economic spending on the real FFA-20 despite hostile NPCs and empty hostile chairs', () => {
    const state = newGame({ mapId: 'ffa-20', seats: networkSeats('ffa', 'ffa-20') });
    const seat = 'p2';
    state.players[seat]!.seated = true;
    state.players[seat]!.resources = {
      credits: 6000,
      metal: 9000,
      food: 800,
      energy: 800,
      microelectronics: 400,
    };
    const home = Object.values(state.planets).find((p) => p.owner === seat)!;
    home.garrison = [{ unit: 'militia', count: 20 }];
    expect(Object.values(state.players).some((player) => !!player.npc)).toBe(true);
    // Deliberately leave the unclaimed opponent at the engine's hostile default.
    state.diplomacy = { ...(state.diplomacy ?? {}), 'p1|p2': 'war' };
    const defense = botBehaviorOrders(state, seat, 1).flat();
    const economy = botBehaviorOrders(state, seat, 2).flat();
    expect(defense.some((a) => a.type === 'unit.build')).toBe(true);
    expect(economy.some((a) => a.type === 'unit.build')).toBe(false);
    expect(economy.some((a) => a.type === 'building.construct')).toBe(true);
    // A real participant at war changes the budget; an empty chair never does.
    state.players.p1!.seated = true;
    expect(
      botBehaviorOrders(state, seat, 2)
        .flat()
        .some((a) => a.type === 'unit.build'),
    ).toBe(true);
  });
});
