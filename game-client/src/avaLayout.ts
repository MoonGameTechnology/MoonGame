/**
 * Corporation battles on generated boards (owner 2026-12-03, M5): «все карты, даже для битв
 * корпораций». The orchestrator picks the format's map from the pool as before; this draws
 * that board afresh for the one battle, seeded by its matchup — the same layout a player's
 * preview redraws from the state's `mapGeography.seed` (`mapPreset`).
 */
import type { GameState, MatchMap } from '../../packages/shared-core/src/index';
import { attachJunctions, generateGalaxy, isGeneratedMap } from './galaxyGenerator';

export function avaLayout(
  mapId: string,
  seed: string,
): { map: MatchMap; dress: (state: GameState) => GameState } | null {
  if (!isGeneratedMap(mapId)) return null;
  const { map, junctions } = generateGalaxy(mapId, seed);
  return {
    map,
    // On the state just built from `map`: the route junctions join its lanes outside the
    // province mosaic, as in `newGame`.
    dress: (state) => {
      attachJunctions(state.planets, junctions);
      return { ...state, mapGeography: { version: 1, seed: map.seed, regions: map.regions } };
    },
  };
}
