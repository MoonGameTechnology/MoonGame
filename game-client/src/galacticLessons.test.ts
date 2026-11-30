import { describe, expect, it } from 'vitest';
import {
  GALACTIC_LESSONS,
  LESSON_FLEET,
  lessonWon,
  type GalacticLesson,
} from '../../decisions/galacticLessons';
import { data, newGame, order, advance } from './game';
import { GUIDE_ASSAULT, GUIDE_TARGET } from '../../decisions/firstMatchGuide';
import { type GameState } from '../../packages/shared-core/src/index';

function exercise(id: GalacticLesson) {
  const me = 'p1';
  const home = 'home_1';
  let state = newGame({
    trainingLesson: id,
    mapId: 'duel-1',
    seats: [{ id: me, name: 'Vega', faction: 'azure', start: home, ai: false, team: 'A' }],
  });
  expect(lessonWon(id, state, me, data)).toBe(false);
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
      state = advance(state, state.time + 120_000).state;
    expect(predicate(state)).toBe(true);
  };
  return { act, until, home, fleet: LESSON_FLEET, state: () => state };
}

describe('Galactic War independent training maps', () => {
  it.each(GALACTIC_LESSONS)('can complete %s from its own fresh map', (id) => {
    const { act, until, home, fleet, state } = exercise(id);
    expect(state().mapId).toBe('training-' + id);
    for (const site of Object.values(state().planets)) {
      expect(site.links?.length).toBeGreaterThan(0);
      for (const link of site.links!) expect(state().planets[link]?.links).toContain(site.id);
    }
    const won = (s: GameState) => lessonWon(id, s, 'p1', data);
    const move = (to: string) => {
      act('fleet.move', { fleetId: fleet, to });
      until((s) => s.fleets[fleet]?.location === to);
    };
    switch (id) {
      case 'navigation':
        move(GUIDE_TARGET);
        break;
      case 'mining':
        act('building.construct', { planetId: GUIDE_TARGET, building: 'metal_station' });
        break;
      case 'science':
        act('technology.research', { technology: 'frigate_design' });
        break;
      case 'shipyard':
        act('unit.build', { planetId: home, unit: 'frigate' });
        break;
      case 'combat':
        move(GUIDE_ASSAULT);
        if (state().fleets.lesson_patrol)
          act('fleet.engage', { fleetId: fleet, targetId: 'lesson_patrol' });
        break;
      case 'docking':
        move(home);
        break;
      case 'sortie':
        act('shuttle.strike', {
          planetId: home,
          squadronId: 'lesson-wing',
          targetPlanetId: GUIDE_ASSAULT,
        });
        break;
      case 'missile': {
        const far = order(
          state(),
          {
            id: 'far',
            playerId: 'p1',
            issuedAt: state().time,
            type: 'missile.launch',
            payload: { planetId: home, squadronId: 'lesson-missile', targetPlanetId: 'relay' },
          },
          state().time,
        );
        expect(far.error).toBe('E_OUT_OF_RANGE');
        act('missile.launch', {
          planetId: home,
          squadronId: 'lesson-missile',
          targetPlanetId: GUIDE_ASSAULT,
        });
        break;
      }
      case 'transport':
        act('army.load', { fleetId: fleet, unit: 'militia', count: 4 });
        until((s) => !!s.fleets[fleet]?.landing?.length);
        move(GUIDE_ASSAULT);
        act('army.unload', { fleetId: fleet, unit: 'militia', count: 4 });
        break;
      case 'assault':
        act('fleet.assault', { fleetId: fleet });
        break;
    }
    until(won);
  });
});
