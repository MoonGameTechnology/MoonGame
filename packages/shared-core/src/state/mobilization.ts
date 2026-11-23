import type { GameData } from '../data/schemas';
import type { GameState, Hero } from './gameState';
import { orderLane } from './buildLane';

/** Read-only shared arbitration; construction and hero modules communicate through events. */
export function mobilizationHead(
  state: GameState,
  planetId: string,
  data: GameData,
): { seq: number; heroId?: string } | null {
  const heads: { seq: number; heroId?: string }[] = (state.planets[planetId]?.buildQueue ?? [])
    .filter((q) => orderLane(data, q) === 'mobilization')
    .map((q) => ({ seq: q.id }));
  for (const hero of Object.values(state.heroes ?? {})) {
    const p = hero.mobilization;
    if (p?.queued && p.target === planetId && p.orderId !== undefined)
      heads.push({ seq: p.orderId, heroId: hero.id });
  }
  return heads.sort((a, b) => a.seq - b.seq)[0] ?? null;
}
/** A hero preparing at an ALLIED world (the `spawn_allied` skill) runs on its own timer and
 *  never takes that world's line (owner 2026-11-22); only a hero rising on its owner's world
 *  does. A queued order is always on the line it was queued on. */
export function heroOnLane(state: GameState, hero: Hero, planetId: string): boolean {
  const p = hero.mobilization;
  if (!p || p.target !== planetId) return false;
  return p.queued === true || state.planets[planetId]?.owner === hero.owner;
}
export function mobilizationBusy(state: GameState, planetId: string, data: GameData): boolean {
  return (
    Object.values(state.heroes ?? {}).some(
      (h) => heroOnLane(state, h, planetId) && !h.mobilization!.queued,
    ) ||
    state.scheduled.some((e) => {
      if (e.type !== 'construction.complete') return false;
      const p = e.payload as { planetId?: string; kind?: string; unit?: string };
      return p.planetId === planetId && orderLane(data, p) === 'mobilization';
    })
  );
}
export function queuedHeroCount(state: GameState, planetId: string): number {
  return Object.values(state.heroes ?? {}).filter(
    (h) => h.mobilization?.queued && h.mobilization.target === planetId,
  ).length;
}
