import { describe, expect, it } from 'vitest';

import { ctx } from './game';
import { data } from './gameData';
import {
  createInitialState,
  veteranFactor,
  veteranHull,
  type Battle,
  type GameState,
} from '../../packages/shared-core/src/index';
/** Бой, где у p1 четыре пережитых боя на юнит. */
function veteranBattle(): { state: GameState; battle: Battle } {
  const state = createInitialState({ seed: 'vet', version: { data: data.version, manifest: '1' } });
  state.fleets.f1 = {
    id: 'f1',
    owner: 'p1',
    location: 'x',
    movement: null,
    traits: [],
    units: [{ unit: 'cruiser', count: 3, battles: 4 }],
  };
  const battle: Battle = {
    id: 'b1',
    location: 'x',
    phase: 'orbital',
    round: 0,
    sides: [{ ref: { kind: 'fleet', fleetId: 'f1' }, owner: 'p1', role: 'attacker' }],
  };
  state.battles.b1 = battle;
  return { state, battle };
}

describe('ветераны Galactic War', () => {
  it('без надбавок к урону и корпусу', () => {
    expect(ctx(0).config?.veteranPower).toBeUndefined();
    const { state, battle } = veteranBattle();
    expect(veteranFactor(state, battle, 'p1', data, ctx(0).config)).toBe(1);
    expect(veteranHull(state, battle, 'p1', data, ctx(0).config)).toBe(0);
  });
});
