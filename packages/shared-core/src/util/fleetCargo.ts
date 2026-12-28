import type { HandlerContext } from '../kernel/module';
import type { Fleet } from '../state/gameState';
import { machineSize, stacksSize } from '../state/shuttle';
import { prepareArmyGroups } from './armySelection';
import { captureCasualtyCost } from './casualtyCost';
import { sumUnitStat, takeFromStacks, unitCount } from './stacks';

export type ReconcileFleetHangar = (h: HandlerContext, fleet: Fleet) => void;

/** Damage edits ship counts in place. Snapshot the hold before the hit. */
export function troopCapacity(h: HandlerContext, fleet: Fleet): number {
  return fleet.landing?.length ? sumUnitStat(fleet.units, h.ctx.data, 'cargoCapacity') : 0;
}

/** A new arrival must not replace troops killed during an earlier landing order. */
function limitTransfers(h: HandlerContext, fleet: Fleet): void {
  const troops = fleet.landing ?? [];
  const assault = fleet.assaultLanding;
  if (assault) {
    if (assault.troops) {
      for (const [unit, count] of Object.entries(assault.troops))
        assault.troops[unit] = Math.min(count, unitCount(troops, unit));
    }
    if (!troops.length || (assault.troops && !Object.values(assault.troops).some(n => n > 0))) {
      delete fleet.assaultLanding;
      h.emit('assault.cancelled', { fleetId: fleet.id, planetId: assault.planetId, owner: fleet.owner, reason: 'lost' });
    }
  }
  if (!fleet.unloading?.length) return;
  prepareArmyGroups(h.state, troops, fleet.unloading, h.ctx.data);
  const left = new Map(troops.map(s => [s.armyGroup, s.count]));
  for (const claim of fleet.unloading) {
    let reserved = 0;
    const sources = claim.sources ?? [];
    for (const part of sources) {
      const available = left.get(part.group) ?? 0;
      part.count = Math.min(part.count, available);
      left.set(part.group, available - part.count);
      reserved += part.count;
    }
    claim.sources = sources.filter(p => p.count > 0);
    claim.count = reserved;
  }
  fleet.unloading = fleet.unloading.filter(c => c.count > 0);
  if (!fleet.unloading.length) delete fleet.unloading;
}

/** Troops already aboard have priority, then embarked wings. Pending loads
 * remain at their source. A surviving group keeps its share of both HP pools. */
export function reconcileFleetCargo(
  h: HandlerContext, fleet: Fleet, previous: number, source: Record<string, unknown>,
): void {
  if (!fleet.landing?.length && !fleet.hangar?.length) return;
  const data = h.ctx.data;
  const capacity = troopCapacity(h, fleet);
  const troops = fleet.landing;
  const wiped = !fleet.units.some(s => s.count > 0);
  if (troops?.length && (wiped || (capacity < previous && stacksSize(troops, data) > capacity))) {
    const cost = captureCasualtyCost(h.state, troops, data);
    const lost = new Map<string, number>();
    let free = capacity;
    for (const stack of troops) {
      const size = machineSize(stack.unit, data);
      const fit = wiped ? 0 : size > 0 ? Math.min(stack.count, Math.floor(free / size)) : stack.count;
      free -= size * fit;
      const count = stack.count - fit;
      if (count <= 0) continue;
      lost.set(stack.unit, (lost.get(stack.unit) ?? 0) + count);
      takeFromStacks([stack], stack.unit, count);
    }
    fleet.landing = troops.filter(s => s.count > 0);
    const costs = cost();
    for (const [unit, count] of lost) h.emit('unit.died', {
      ...source, owner: fleet.owner, fleetId: fleet.id, unit, count, lossCost: costs[unit] ?? {}, cargo: true,
    });
    limitTransfers(h, fleet);
  }
  if (fleet.hangar?.length) h.capability<ReconcileFleetHangar>('shuttle.resizeHangar')?.(h, fleet);
}
