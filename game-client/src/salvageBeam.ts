import type { DomainEvent, GameState, RoadPoint } from '../../packages/shared-core/src/index';
import { fleetAnchor } from './fleetGeometry';
import { lostHullPoint } from './fleetLosses';
import { costText } from './format';
import { motionOn } from './graphicsPrefs';
import { unworld, visible, world } from './mapCamera';
import { fleetSeen, known } from './mapFog';
import { paintSalvage } from './salvageBeamArt';

type Payout = { playerId: string; location: string; resources: Record<string, number> };
type Ending = { location: string; winners?: string[]; fleets?: string[]; phase: string };
type Beam = {
  start: number;
  owner: string;
  node: string;
  fleet?: string;
  source: RoadPoint;
  label: string;
};

const beams: Beam[] = [];
const DURATION = 1780;

export function clearSalvage(): void {
  beams.length = 0;
}

// A victory doesn't guarantee a payout. The fortress and its ships can pay separately
// in the same step. The private resource bag is authoritative and never leaves this view.
export function receiveSalvage(s: GameState, me: string, events: DomainEvent[], at: number): void {
  if (!motionOn() || !events.some(e => e.type === 'salvage.paid')) return;
  const paid = new Map<string, Record<string, number>>();
  for (const e of events) {
    if (e.type !== 'salvage.paid') continue;
    const p = e.payload as Payout;
    if (p.playerId !== me) continue;
    const bag = paid.get(p.location) ?? {};
    for (const [k, n] of Object.entries(p.resources ?? {})) {
      if (Number.isFinite(n) && n > 0) bag[k] = (bag[k] ?? 0) + n;
    }
    if (Object.keys(bag).length) paid.set(p.location, bag);
  }
  for (const e of events) {
    if (e.type !== 'battle.resolved') continue;
    const p = e.payload as Ending;
    const node = p.location;
    const bag = paid.get(node);
    if (!bag || !p.winners?.includes(me)) continue;
    const fleet = p.fleets?.find(id => s.fleets[id]?.owner === me);
    const f = fleet && s.fleets[fleet];
    const site = s.planets[node];
    const ground = p.phase === 'ground' && site?.owner === me && known(node);
    const anchor = f && fleetSeen(f) ? fleetAnchor(f) : ground ? world(site.position) : null;
    if (!anchor || !visible(anchor, 64)) continue;
    // Lane battles use the actual last visible wreck rather than the road's endpoint.
    const wreck = p.fleets?.map(lostHullPoint).find(point => point !== undefined);
    const source = wreck ?? unworld(anchor);
    beams.push({ start: at + 410, owner: me, node, fleet, source, label: '+' + costText(bag) });
    if (beams.length > 10) beams.shift();
    paid.delete(node);
  }
}

export function drawSalvage(s: GameState, g: CanvasRenderingContext2D, now: number): void {
  if (!beams.length) return;
  if (!motionOn()) return clearSalvage();
  for (let i = beams.length - 1; i >= 0; i--) {
    const b = beams[i]!;
    const age = now - b.start;
    const f = b.fleet ? s.fleets[b.fleet] : undefined;
    const site = s.planets[b.node];
    const anchor = b.fleet
      ? f?.owner === b.owner && fleetSeen(f) ? fleetAnchor(f) : null
      : site?.owner === b.owner && known(b.node) ? world(site.position) : null;
    if (!anchor || age >= DURATION || !visible(anchor, 64)) {
      beams.splice(i, 1);
      continue;
    }
    if (age >= 0) paintSalvage(g, world(b.source), anchor, age / DURATION, b.label);
  }
}
