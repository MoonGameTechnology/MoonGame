import {
  aircraftLoadingPlaces,
  hangarMachines,
  isMissileStack,
  stacksSize,
  sumUnitStat,
  type Fleet,
  type GameData,
  type GameState,
  type UnitStack,
} from '../../packages/shared-core/src/index';
import { fleetAloftPlaces } from '../../decisions/fleetHolds';

export const cargoColors = { missiles: '#fc85ac', aircraft: '#80c6ff', ground: '#ffd072' };
export type CargoKind = keyof typeof cargoColors;
export interface CargoRow {
  kind: CargoKind;
  count: number;
  places: number;
}
export interface FleetCargo {
  capacity: number;
  used: number;
  reserved: number;
  aloft: number;
  free: number;
  over: number;
  rows: CargoRow[];
}

/** One shared hold. Returning squadrons and incoming lifts reserve space but are
 * not aboard yet. Disembarking troops remain aboard until the lift completes. */
export function fleetCargo(s: GameState, f: Fleet, data: GameData): FleetCargo | null {
  const capacity = sumUnitStat(f.units, data, 'cargoCapacity');
  const machines = hangarMachines(f);
  const rows: CargoRow[] = [];
  let used = 0;
  function add(kind: CargoKind, stacks: readonly UnitStack[]): void {
    const places = stacksSize(stacks, data);
    const count = stacks.reduce((n, st) => n + Math.max(0, st.count), 0);
    used += places;
    rows.push({ kind, places, count });
  }
  add(
    'missiles',
    machines.filter((st) => isMissileStack(st, data)),
  );
  add(
    'aircraft',
    machines.filter((st) => !isMissileStack(st, data)),
  );
  add('ground', f.landing ?? []);
  const reserved = stacksSize(f.loading, data) + aircraftLoadingPlaces(f);
  const aloft = fleetAloftPlaces(s, f, data);
  const available = capacity - used - reserved - aloft;
  if (!capacity && !available) return null;
  return {
    capacity,
    used,
    reserved,
    aloft,
    free: Math.max(0, available),
    over: Math.max(0, -available),
    rows,
  };
}
