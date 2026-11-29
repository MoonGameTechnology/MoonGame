import { describe, expect, it } from 'vitest';
import { lessonScenario, type GalacticLesson } from '../../decisions/galacticLessons';
import { data, newGame, order, advance } from './game';
import { GUIDE_ASSAULT, GUIDE_TARGET, guideFleet } from '../../decisions/firstMatchGuide';
import { hullFraction, type GameState } from '../../packages/shared-core/src/index';

function exercise(id: GalacticLesson) {
  const me = 'p1';
  const home = 'home_1';
  const source = newGame({
    mapId: 'duel-1',
    seats: [{ id: me, name: 'Vega', faction: 'azure', start: home, ai: false, team: 'A' }],
  });
  let state = lessonScenario(source, me, data, id);
  const fleet = Object.values(state.fleets).find((f) => f.owner === me)!;
  let sequence = 0;
  const act = (type: string, payload: unknown) => {
    const r = order(
      state,
      { id: 'lesson-' + ++sequence, playerId: me, issuedAt: state.time, type, payload },
      state.time,
    );
    expect({ type, error: r.error }).toEqual({ type, error: undefined });
    state = r.state;
  };
  const until = (predicate: (s: GameState) => boolean) => {
    for (let i = 0; i < 480 && !predicate(state); i++)
      state = advance(state, state.time + 900_000).state;
    expect(predicate(state)).toBe(true);
  };
  return { act, until, home, fleet: fleet.id, state: () => state };
}

describe('Galactic War independent training maps', () => {
  it('builds the actual asteroid rig and receives metal', () => {
    const { act, until, fleet, state } = exercise('outpost');
    act('fleet.move', { fleetId: fleet, to: GUIDE_TARGET });
    until((s) => s.planets[GUIDE_TARGET]!.owner === 'p1');
    act('building.construct', { planetId: GUIDE_TARGET, building: 'metal_station' });
    until((s) => s.planets[GUIDE_TARGET]!.buildings.some((b) => b.type === 'metal_station'));
    const before = state().players.p1!.resources.metal!;
    until((s) => s.players.p1!.resources.metal! > before);
  });
  it('can research and use the new hull from a fresh map', () => {
    const { act, until, home } = exercise('research');
    act('technology.research', { technology: 'frigate_design' });
    act('technology.queue', { technology: 'cruiser_design' });
    until((s) => !!s.players.p1!.technologies!.completed.includes('frigate_design'));
    act('unit.build', { planetId: home, unit: 'frigate' });
  });
  it('can engage the patrol and return for dock repairs', () => {
    const { act, until, fleet, home } = exercise('repair');
    act('fleet.engage', { fleetId: fleet, targetId: 'lesson_patrol' });
    until((s) => !s.fleets.lesson_patrol);
    act('fleet.move', { fleetId: fleet, to: home });
    until(
      (s) =>
        guideFleet(s, 'p1')?.location === home && hullFraction(guideFleet(s, 'p1')!, data) >= 0.999,
    );
  });
  it('launches both weapons from the prepared airbase', () => {
    const { act, home } = exercise('air');
    act('shuttle.strike', {
      planetId: home,
      squadronId: 'lesson-wing',
      targetPlanetId: GUIDE_ASSAULT,
    });
    act('missile.launch', {
      planetId: home,
      squadronId: 'lesson-missile',
      targetPlanetId: GUIDE_ASSAULT,
    });
  });
  it('can load, fly and land on the defended world', () => {
    const { act, until, fleet } = exercise('landing');
    act('army.load', { fleetId: fleet, unit: 'militia', count: 8 });
    until((s) => !!s.fleets[fleet]?.landing?.length);
    act('fleet.move', { fleetId: fleet, to: GUIDE_ASSAULT });
    until((s) => s.fleets[fleet]?.location === GUIDE_ASSAULT);
    act('fleet.assault', { fleetId: fleet });
    until((s) => s.planets[GUIDE_ASSAULT]!.owner === 'p1');
  });
});
