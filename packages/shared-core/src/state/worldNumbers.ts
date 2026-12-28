import { isProvinceSite } from './forkSite';
import type { GameState } from './gameState';

// UIX-5.2. The localized client owns the labels. Map numbering only needs their count.
export const WORLD_NAME_COUNT = 36;

/** Original FNV-1a name pool index and preferred suffix (1..9). */
export function worldNameSeed(id: string) {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i++) {
    hash = Math.imul(hash ^ id.charCodeAt(i), 16777619) >>> 0;
  }
  return { index: hash % WORLD_NAME_COUNT, number: (Math.floor(hash / WORLD_NAME_COUNT) % 9) + 1 };
}

/** Reserve every first choice in id order before filling collisions. Cycle through
 * 1..9, then use 10 and up. This preserves existing open-map and preview names. */
export function worldNumbers(ids: Iterable<string>): ReadonlyMap<string, number> {
  const taken = Array.from({ length: WORLD_NAME_COUNT }, () => new Set<number>());
  const result = new Map<string, number>();
  const rest: string[] = [];
  for (const id of [...ids].sort()) {
    const { index, number } = worldNameSeed(id);
    const used = taken[index]!;
    if (used.has(number)) rest.push(id);
    else {
      used.add(number);
      result.set(id, number);
    }
  }
  for (const id of rest) {
    const { index, number } = worldNameSeed(id);
    const used = taken[index]!;
    let n = number;
    for (let k = 1; used.has(n); k++) n = k < 9 ? ((number - 1 + k) % 9) + 1 : k + 1;
    used.add(n);
    result.set(id, n);
  }
  return result;
}

// A broadcast projects the same complete board for each seat. Never retain old matches.
const byBoard = new WeakMap<GameState['planets'], ReadonlyMap<string, number>>();
function boardNumbers(planets: GameState['planets']) {
  let numbers = byBoard.get(planets);
  if (!numbers) {
    numbers = worldNumbers(Object.keys(planets).filter(id => isProvinceSite(planets[id]!)));
    byBoard.set(planets, numbers);
  }
  return numbers;
}

/** Label only nodes that survived fog filtering. A second projection (e.g. the
 * temporary-lane overlay) must keep the original numbers on its partial input. */
export function numberChart(state: GameState, view: GameState): void {
  if (!state.match.darkFog || state.match.status === 'ended') return;
  let numbers: ReadonlyMap<string, number> | undefined;
  for (const p of Object.values(view.planets)) {
    if (p.chartNumber !== undefined || !isProvinceSite(p)) continue;
    numbers ??= boardNumbers(state.planets);
    const number = numbers.get(p.id);
    if (number !== undefined) p.chartNumber = number;
  }
}
