import { expect, it } from 'vitest';
import { shippedGameData } from '../../data/bundle';
import { effectiveStats, type Fleet, type GameState } from '../../packages/shared-core/src/index';
import { FORTRESS_BODY, fortressFleetId } from '../../packages/shared-core/src/state/fortress';
import { fortressRepairLights } from './fortressRepairArt';

it('restores lights from hull HP and only welds during an active, unblocked hull repair', () => {
  const data = shippedGameData();
  const body = { unit: FORTRESS_BODY, count: 1, stationScale: 2, hp: 0 };
  const full = effectiveStats(data.units[FORTRESS_BODY]!, body, data).hp!;
  body.hp = full / 2;
  const fleet = { id: fortressFleetId('s'), owner: 'me', units: [body] } as Fleet;
  const site = { id: 's', stationHost: 'world', fortress: { level: 2, repair: { remainingHp: full / 2 } } };
  const state = { planets: { s: site }, battles: {} } as unknown as GameState;
  expect(fortressRepairLights(state, fleet, 'me', data)).toEqual({ health: 0.5, welding: true });
  expect(fortressRepairLights(state, fleet, 'other', data)).toBeUndefined();
  state.battles = { battle: { id: 'battle', location: 'world', phase: 'orbital', sides: [], round: 1 } };
  expect(fortressRepairLights(state, fleet, 'me', data)?.welding).toBe(false);
  state.battles = {};
  delete state.planets.s!.fortress!.repair;
  expect(fortressRepairLights(state, fleet, 'me', data)).toEqual({ health: 0.5, welding: false });
  body.hp = full;
  expect(fortressRepairLights(state, fleet, 'me', data)).toEqual({ health: 1, welding: false });
});
