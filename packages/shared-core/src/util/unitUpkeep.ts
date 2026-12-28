import type { Fleet, GameState, Planet, Squadron, UnitStack } from '../state/gameState';

type Visit = (owner: string, stacks: UnitStack[]) => void;

/** Aircraft and embarked troops move together. A boarding reservation is not
 * another copy of the wing. At takeoff the strike replaces the hangar entry. */
function wing(owner: string, squad: Pick<Squadron, 'units' | 'cargo'>, visit: Visit): void {
  visit(owner, squad.units);
  if (squad.cargo) visit(owner, squad.cargo);
}

export function visitFleetUpkeep(fleet: Fleet, visit: Visit): void {
  visit(fleet.owner, fleet.units);
  if (fleet.landing) visit(fleet.owner, fleet.landing);
  for (const squad of fleet.hangar ?? []) wing(fleet.owner, squad, visit);
}

export function visitAirborneUpkeep(state: GameState, visit: Visit): void {
  // The home base may be gone or captured while the wing is away.
  for (const strike of state.strikes ?? []) wing(strike.owner, strike, visit);
}

export function visitPlanetUpkeep(planet: Planet, visit: Visit): void {
  for (const b of planet.beachheads ?? []) visit(b.owner, b.units);
  if (planet.owner === null) return;
  visit(planet.owner, planet.garrison);
  for (const squad of planet.hangar ?? []) wing(planet.owner, squad, visit);
}
