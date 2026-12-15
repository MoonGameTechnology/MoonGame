import type { GameData } from '../data/schemas';
import { hangarUsed } from './shuttle';
import type { CompletePayload } from './construction';
import { capitolId } from './capitol';
import { isForkSite } from './forkSite';
import type { GameState } from './gameState';
import { isCapturable } from './sectorKind';

export function transferableTerritory(data: GameData, state: GameState, owner: string, id: string): boolean {
  const territory = state.planets[id];
  return !!territory && territory.owner === owner && isCapturable(data, territory) &&
    !isForkSite(territory) && !territory.fortress && !territory.stationHost &&
    state.capital?.[owner] !== id && !territory.buildings.some(b => b.type === capitolId(data)) &&
    !territory.garrison.some(unit => unit.count > 0) && !territory.beachheads?.length &&
    !hangarUsed(territory) && !territory.buildQueue?.length && !territory.pausedConstruction?.length &&
    !state.scheduled.some(e => e.type === 'construction.complete' && (e.payload as CompletePayload)?.planetId === id) &&
    !Object.values(state.heroes ?? {}).some(hero => hero.mobilization?.target === id) &&
    !Object.values(state.battles).some(battle => battle.location === id);
}
