import type { DomainEvent, Fleet, GameState } from '../../packages/shared-core/src/index';
import type { FleetGauge } from './fleetGauge';
import type { HullPose } from './fleetLossArt';
import { lastHull } from './fleetLosses';
import { motionOn } from './graphicsPrefs';

type Point = { x: number; y: number };
export interface DockBadge {
  owner: string;
  ships: number;
  ship: Point;
  planet: Point | null;
  cx: number;
  cy: number;
  model: FleetGauge;
}

export interface Dock {
  start: number;
  location: string | null;
  home: DockBadge;
  incoming: { id: string; badge: DockBadge; pose: HullPose }[];
}

export const CONTACT = 424;
const LIFE = 820;
const docks = new Map<string, Dock>();

export function clearDocking(): void {
  docks.clear();
}

export function smoothStep(t: number): number {
  const x = Math.max(0, Math.min(1, t));
  return x * x * (3 - 2 * x);
}

// Only a confirmed merge can retire a badge. Both ships must have been drawn
// in the previous frame. Never infer a merger from a missing fleet in a snapshot.
export function noteDocking(
  s: GameState,
  me: string,
  event: DomainEvent,
  start: number,
  previous: (id: string) => DockBadge | null,
): void {
  const p = event.payload as {
    owner?: string;
    from?: string;
    into?: string;
    unobservedBy?: string;
  };
  if (
    event.type !== 'fleet.merged' ||
    !p?.from ||
    !p.into ||
    p.owner !== me ||
    p.unobservedBy === me ||
    !motionOn()
  )
    return;
  const fleet = s.fleets[p.into];
  if (!fleet || fleet.owner !== me || fleet.movement || fleet.battleId || s.fleets[p.from]) return;
  const home = previous(p.into);
  const badge = previous(p.from);
  const pose = lastHull(p.from);
  if (!home || !badge || !pose || home.owner !== me || badge.owner !== me || !lastHull(p.into))
    return;
  // A catch-up snapshot can skip an entire flight. Don't draw a shortcut across the map.
  if (Math.hypot(home.ship.x - badge.ship.x, home.ship.y - badge.ship.y) > 180) return;
  const active = docks.get(p.into);
  if (active && start - active.start < LIFE && active.incoming.some((i) => i.id === p.from)) return;
  const dock: Dock =
    active && start - active.start < CONTACT
      ? active
      : { start, home, location: fleet.location, incoming: [] };
  // Simultaneous arrivals share one contact and one authoritative final count.
  if (dock.incoming.length < 3) dock.incoming.push({ id: p.from, badge, pose });
  docks.set(p.into, dock);
  if (docks.size > 12) docks.delete(docks.keys().next().value!);
}

export function activeDock(f: Fleet, now: number): Dock | undefined {
  const dock = docks.get(f.id);
  if (!dock) return;
  if (
    now - dock.start >= LIFE ||
    f.movement ||
    f.battleId ||
    f.owner !== dock.home.owner ||
    f.location !== dock.location ||
    !motionOn()
  ) {
    docks.delete(f.id);
    return;
  }
  return dock;
}

// Removing a neighbour changes orbit slots immediately. Keep the receiver on
// its old bearing until contact and ease onto the new slot along the short arc.
// Drawing and picking use this same anchor. The world position never changes.
export function dockingAngle(f: Fleet, angle: number): number {
  if (!docks.has(f.id)) return angle;
  const now = performance.now();
  const dock = activeDock(f, now);
  if (!dock?.home.planet) return angle;
  const { planet, ship } = dock.home;
  const delta = Math.atan2(ship.y - planet.y, ship.x - planet.x) - angle;
  return (
    angle +
    Math.atan2(Math.sin(delta), Math.cos(delta)) * (1 - smoothStep((now - dock.start - 350) / 430))
  );
}

export function finishDockFrame(visible: ReadonlyMap<string, DockBadge>, detailed: boolean): void {
  for (const id of docks.keys()) if (!detailed || !visible.has(id)) docks.delete(id);
}
