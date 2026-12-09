import { describe, expect, it } from 'vitest';
import { newGame, networkSeats } from './matchSetup';
import { data } from './gameData';
import { order, advance } from './protoKernel';
import { spawnHero, buildUnit, act } from '../../decisions/actions';
import {
  createKernel,
  constructionModule,
  heroModule,
  activeHeroCount,
  matchUnitCost,
} from '../../packages/shared-core/src/index';

function ready() {
  const s = newGame({ mapId: 'duel-1', seats: networkSeats('ffa', 'duel-1') });
  s.players.p1!.technologies!.completed = Object.keys(data.technologies);
  for (const key of Object.keys(s.players.p1!.resources)) s.players.p1!.resources[key] = 100000;
  s.planets.home_1!.buildings.push(
    { type: 'barracks', level: 1, hp: 100 },
    { type: 'factory', level: 1, hp: 100 },
  );
  const hero = Object.values(s.heroes!).find((h) => h.owner === 'p1')!;
  return { s, hero };
}
type State = ReturnType<typeof ready>['s'];
const activeUnits = (s: State) => s.scheduled.filter((e) => e.type === 'construction.complete');
/** A hero an older save left waiting on the world's line (before HPR-1.8.2): the rule no
 *  longer creates one, but a save restored from before it still carries it. */
function legacyWaiting(s: State, heroId: string): State {
  const next = JSON.parse(JSON.stringify(s)) as State;
  next.heroes![heroId]!.mobilization = {
    target: 'home_1', startedAt: next.time, readyAt: next.time, queued: true, orderId: next.scheduleSeq++,
  };
  return next;
}

describe('hero mobilization beside the ground line (HPR-1.8.2)', () => {
  it('a hero ordered behind a unit starts at once, on its own timer, and pays at the start', () => {
    const { s, hero } = ready();
    const troop = order(s, buildUnit('p1', 'home_1', 'militia', 1), s.time);
    expect(troop.error).toBeUndefined();
    const spawned = order(troop.state, spawnHero('p1', hero.id, 'home_1'), s.time);
    expect(spawned.error).toBeUndefined();
    const mob = spawned.state.heroes![hero.id]!.mobilization!;
    expect(mob.queued).toBeUndefined();
    expect(mob.readyAt).toBeGreaterThan(s.time);
    expect(activeHeroCount(spawned.state, 'p1')).toBe(1);
    expect(activeUnits(spawned.state)).toHaveLength(1);
    const restored = JSON.parse(JSON.stringify(spawned.state));
    const done = advance(restored, mob.readyAt).state;
    expect(done.heroes![hero.id]!.fleetId).toBeTruthy();
  });
  it('a running hero leaves the line free, and a duplicate spawn cannot reserve another slot', () => {
    const { s, hero } = ready();
    const first = order(s, spawnHero('p1', hero.id, 'home_1'), s.time);
    const duplicate = order(first.state, spawnHero('p1', hero.id, 'home_1'), s.time);
    expect(duplicate.error).toBe('E_HERO_MOBILIZING');
    const unit = order(first.state, buildUnit('p1', 'home_1', 'militia', 1), s.time);
    expect(unit.error).toBeUndefined();
    expect(activeUnits(unit.state)).toHaveLength(1);
    expect(unit.state.planets.home_1!.buildQueue ?? []).toHaveLength(0);
  });
  it('a hero does not take one of the five waiting places', () => {
    const { s, hero } = ready();
    let state = order(s, buildUnit('p1', 'home_1', 'militia', 1), s.time).state;
    for (let i = 0; i < 4; i++) state = order(state, buildUnit('p1', 'home_1', 'militia', 1), s.time).state;
    const spawned = order(state, spawnHero('p1', hero.id, 'home_1'), s.time);
    expect(spawned.error).toBeUndefined();
    // The fifth waiting place is still the units' own: the hero did not take it.
    const fifth = order(spawned.state, buildUnit('p1', 'home_1', 'tank', 1), s.time);
    expect(fifth.error).toBeUndefined();
    expect(order(fifth.state, buildUnit('p1', 'home_1', 'tank', 1), s.time).error).toBe('E_QUEUE_FULL');
  });
  it('an old save’s waiting hero is cancelled only by its owner, and frees its reservation', () => {
    const { s, hero } = ready();
    const first = order(s, buildUnit('p1', 'home_1', 'militia', 1), s.time).state;
    const waiting = legacyWaiting(first, hero.id);
    const payload = { heroId: hero.id };
    expect(order(waiting, act('p2', 'hero.mobilization.cancel', payload), s.time).error).toBe('E_FORBIDDEN');
    const cancelled = order(waiting, act('p1', 'hero.mobilization.cancel', payload), s.time);
    expect(cancelled.error).toBeUndefined();
    expect(cancelled.state.heroes![hero.id]!.mobilization).toBeUndefined();
    expect(activeHeroCount(cancelled.state, 'p1')).toBe(0);
    const live = order(s, spawnHero('p1', hero.id, 'home_1'), s.time).state;
    expect(order(live, act('p1', 'hero.mobilization.cancel', payload), s.time).error).toBe('E_FORBIDDEN');
  });
  it('an old save’s waiting hero starts once the unit ahead of it is done, paid at its start', () => {
    const { s, hero } = ready();
    const first = order(s, buildUnit('p1', 'home_1', 'militia', 1), s.time).state;
    let state = legacyWaiting(first, hero.id);
    const deadline = activeUnits(state)[0]!.at;
    for (const k of Object.keys(state.players.p1!.resources)) state.players.p1!.resources[k] = 0;
    Object.assign(state.players.p1!.resources, matchUnitCost(state, data.units.hero!));
    // Direct kernel advance avoids unrelated empire production replenishing the test wallet.
    const kernel = createKernel([constructionModule, heroModule]);
    const result = kernel.advanceTo(state, { now: deadline, data });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    state = result.state;
    expect(state.heroes![hero.id]!.mobilization?.queued).toBeUndefined();
    expect(state.scheduled.filter((e) => e.type === 'hero.mobilization.complete')).toHaveLength(1);
  });
  it('does not deploy a preparing hero on a captured planet', () => {
    const { s, hero } = ready();
    const waiting = legacyWaiting(order(s, buildUnit('p1', 'home_1', 'militia', 1), s.time).state, hero.id);
    const kernel = createKernel([
      constructionModule,
      heroModule,
      {
        id: 'capture-test',
        version: '1',
        setup(api) {
          api.onAction('test.capture', (_a, h) => {
            h.state.planets.home_1!.owner = 'p2';
            h.emit('planet.captured', { planetId: 'home_1', owner: 'p2' });
          });
        },
      },
    ]);
    const result = kernel.applyAction(waiting, act('p2', 'test.capture', {}), { now: waiting.time, data });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.state.heroes![hero.id]!.fleetId).toBeUndefined();
    expect(result.state.heroes![hero.id]!.mobilization).toBeUndefined();
  });
});
