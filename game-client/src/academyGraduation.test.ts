import { describe, expect, it } from 'vitest';
import {
  GRADUATION_BOT,
  GRADUATION_BOT_HOME,
  GRADUATION_HOME,
  GRADUATION_MAP,
} from '../../decisions/academyGraduation';
import { lessonWon } from '../../decisions/galacticLessons';
import { getStance } from '../../packages/shared-core/src/index';
import { lessonForMap } from '../../packages/protocol/src/training';
import { data, newGame } from './game';
import { graduationSetup } from './graduationSetup';

const seat = { id: 'p1', name: 'Vega', faction: 'azure', start: 'home_9', ai: false };

describe('act X «Graduation»: a duel against the main-match bot', () => {
  const world = () => newGame({ trainingLesson: 'graduation', seats: [seat] });

  it('is a small duel map read as the act, with the bot on the second seat at war', () => {
    const s = world();
    expect(s.mapId).toBe(GRADUATION_MAP);
    expect(lessonForMap(s.mapId)).toBe('graduation');
    expect(s.modeId).toBe('duel');
    expect(s.planets[GRADUATION_HOME]?.owner).toBe('p1');
    expect(s.planets[GRADUATION_BOT_HOME]?.owner).toBe(GRADUATION_BOT);
    expect(s.players[GRADUATION_BOT]?.ai).toBe(true);
    expect(s.players.p1?.ai).toBeFalsy();
    expect(getStance(s, 'p1', GRADUATION_BOT)).toBe('war');
    expect(Object.values(s.planets).filter((p) => p.kind === 'planet').length).toBeLessThan(10);
  });

  it('is the same galaxy on every run', () => {
    expect(JSON.stringify(world().planets)).toBe(JSON.stringify(world().planets));
  });

  it('is passed by taking the bot capital, not before', () => {
    const s = world();
    expect(lessonWon('graduation', s, 'p1', data)).toBe(false);
    s.planets[GRADUATION_BOT_HOME]!.owner = 'p1';
    expect(lessonWon('graduation', s, 'p1', data)).toBe(true);
  });

  it('gives the launch a bot seat, so the match runs its turn', () => {
    const setup = graduationSetup({ seats: [seat] });
    expect(setup.seats.map((x) => [x.id, x.ai, x.team])).toEqual([
      ['p1', false, 'A'],
      [GRADUATION_BOT, true, 'B'],
    ]);
    expect(graduationSetup(setup)).toEqual(setup);
  });
});
