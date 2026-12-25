import type { GameState } from '../packages/shared-core/src/index';

/** The proving ground controls every opponent, plus NPCs explicitly marked for field AI. */
export function provingGroundSeats(state: GameState, me: string): Map<string, 'weak'> {
  return new Map(Object.values(state.players)
    .filter((p) => p.id !== me && (!p.npc || p.ai === true))
    .map((p) => [p.id, 'weak' as const]));
}
