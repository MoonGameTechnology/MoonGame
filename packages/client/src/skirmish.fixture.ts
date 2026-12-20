import { buildStateFromMap, parseMatchMap, type GameData, type GameState } from '@void/shared-core';
import skirmishMap from '../../../data/maps/skirmish-1.json';

/** A ready-to-render single-player `GameState` built from the shipped skirmish map. */
export function skirmishState(data: GameData): GameState {
  return buildStateFromMap(parseMatchMap(skirmishMap), data);
}
