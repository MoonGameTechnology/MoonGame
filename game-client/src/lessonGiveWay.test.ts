import { describe, expect, it } from 'vitest';
import { lessonWon } from '../../decisions/galacticLessons';
import { GUIDE_ASSAULT } from '../../decisions/firstMatchGuide';
import { finishOnWin } from './galacticLessons';
import type { SpotlightStep } from './spotlight';
import { data, newGame } from './game';

/** Owner's report 2026-12-03: an act reached by another route (the world taken by fleet
 *  before the recon, or without the air strike) must end, not loop on its next step. */
describe('academy steps give way to a won act', () => {
  const stateStep = (when: () => boolean): SpotlightStep => ({
    id: 's',
    copy: 's',
    target: null,
    advance: { on: 'state', when },
  });

  it('a state step passes once the act is won, even if its own condition never holds', () => {
    let won = false;
    const [step] = finishOnWin([stateStep(() => false)], () => won);
    const advance = step!.advance as { on: 'state'; when: () => boolean };
    expect(advance.when()).toBe(false);
    won = true;
    expect(advance.when()).toBe(true);
  });

  it('keeps the own condition and leaves tap steps alone', () => {
    const tap: SpotlightStep = { id: 't', copy: 't', target: null, advance: { on: 'tap' } };
    const [own, same] = finishOnWin([stateStep(() => true), tap], () => false);
    expect((own!.advance as { when: () => boolean }).when()).toBe(true);
    expect(same).toBe(tap);
  });

  it.each(['air-operation', 'spies'] as const)(
    '%s is won once the pirate world is ours, whatever took it',
    (id) => {
      const me = 'p1';
      const state = newGame({
        trainingLesson: id,
        mapId: 'duel-1',
        seats: [{ id: me, name: 'Vega', faction: 'azure', start: 'home_1', ai: false, team: 'A' }],
      });
      expect(lessonWon(id, state, me, data)).toBe(false);
      state.planets[GUIDE_ASSAULT]!.owner = me;
      expect(lessonWon(id, state, me, data)).toBe(true);
    },
  );
});
