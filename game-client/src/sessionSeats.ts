/**
 * ADDR-6 — the seat layout of a hosted session, as `GET /matches/:id/seats` serves it
 * (`registerSeatsApi`), projected from the session's state. Moved out of the game host
 * (SLIM-6) unchanged.
 */
import type { GameState } from '../../packages/shared-core/src/index';
import { ORIGINAL_FFA20 } from './galaxyGenerator';
import { PLAYABLE_FACTIONS, networkLayoutOf, type NetworkMatchMode } from './matchSetup';

export function availableSessionHouses(
  state: GameState,
  mode: NetworkMatchMode,
  plan = networkLayoutOf(state, mode),
): string[] {
  return plan.length ? [...new Set(plan.map((seat) => seat.faction))] : [...PLAYABLE_FACTIONS];
}

/** `nickOf` — seat → public nick of the account holding it (`null`: a nameless holder); a
 *  seat absent from it is free. */
export function sessionSeatLayout(
  state: GameState,
  mode: NetworkMatchMode,
  nickOf: ReadonlyMap<string, string | null>,
) {
  // The homeworld from the match's setup, never from live ownership (which would
  // retell every capture and loss to whoever reads the layout).
  const plan = networkLayoutOf(state, mode);
  const seed = state.match.darkFog ? undefined : state.mapGeography?.seed;
  const original = state.mapId === 'ffa-20' && state.planets.home_sun_20;
  const starts = new Map(plan.map((seat) => [seat.id, seat.start]));
  return {
    ...(state.match.randomSpawn ? { randomSpawn: true } : {}),
    mapId: state.mapId ?? 'nexus',
    layoutSeed: original && seed && !seed.startsWith('ava:') && !seed.startsWith(ORIGINAL_FFA20)
      ? ORIGINAL_FFA20 + seed : seed,
    houses: availableSessionHouses(state, mode, plan),
    ended: state.match.status === 'ended',
    seats: Object.values(state.players)
      .filter((p) => !p.npc)
      .map((p) => ({
        playerId: p.id,
        name: nickOf.get(p.id) === null ? p.faction : p.name,
        faction: p.faction,
        start: starts.get(p.id) ?? null,
        taken: nickOf.has(p.id),
        nick: nickOf.get(p.id) ?? null,
      })),
  };
}
