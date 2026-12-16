import {
  heroCooldownKey,
  type DomainEvent,
  type GameState,
} from '../../packages/shared-core/src/index';
import { lastHull } from './fleetLosses';
import { fleetAnchor } from './fleetGeometry';
import { motionOn } from './graphicsPrefs';
import { visible, world } from './mapCamera';
import { smooth } from './roadClash';
import { paintTransit } from './heroRelocationArt';

interface Transit {
  owner: string;
  to: string;
  recall: boolean;
  at: number;
  source: ReturnType<typeof lastHull>;
}
const active = new Map<string, Transit>();
const deadlines = new Map<string, number>();

export function clearTransits(): void {
  active.clear();
  deadlines.clear();
}

export function noteTransit(s: GameState, me: string, e: DomainEvent, now: number): void {
  if (e.type !== 'hero.recalled' && e.type !== 'hero.jumped') return;
  const p = e.payload as {
    owner?: string;
    heroId?: string;
    fleetId?: string;
    to?: string;
    unobservedBy?: string;
  };
  if (!p?.heroId || !p.fleetId || !p.to || p.owner !== me || p.unobservedBy === me) return;
  const hero = s.heroes?.[p.heroId],
    fleet = s.fleets[p.fleetId];
  if (
    !hero?.alive ||
    hero.owner !== me ||
    hero.fleetId !== p.fleetId ||
    fleet?.owner !== me ||
    fleet.location !== p.to ||
    !s.planets[p.to]
  )
    return;
  // The ability deadline is stable across duplicate deliveries. Snapshots alone never start a cue.
  const recall = e.type === 'hero.recalled';
  const until = hero.cooldowns?.[heroCooldownKey(recall ? 'recall' : 'jump')];
  const key = e.type + ':' + p.heroId;
  if (!until || until <= s.time || until <= (deadlines.get(key) ?? 0)) return;
  deadlines.set(key, until);
  active.delete(p.fleetId);
  if (!motionOn() || fleet.movement || fleet.edge || fleet.battleId) return;
  // A jump can interrupt a march. The departure node is not the ship's last position.
  const pose = lastHull(p.fleetId);
  active.set(p.fleetId, {
    owner: me,
    to: p.to,
    recall,
    at: now,
    source: pose?.owner === me ? pose : undefined,
  });
}

export function prepareTransits(s: GameState, me: string, now: number): void {
  for (const [id, cue] of active) {
    const f = s.fleets[id];
    if (
      !motionOn() ||
      now - cue.at >= 1650 ||
      cue.owner !== me ||
      f?.owner !== me ||
      f.location !== cue.to ||
      !s.planets[cue.to] ||
      f.movement ||
      f.edge ||
      f.battleId
    )
      active.delete(id);
  }
}

export function transitReveal(id: string, now: number): number {
  const cue = active.get(id);
  return cue?.source ? smooth((now - cue.at - 684) / 238) : 1;
}

export function drawTransits(s: GameState, g: CanvasRenderingContext2D, now: number): void {
  for (const [id, cue] of active) {
    const dest = fleetAnchor(s.fleets[id]!);
    const start = cue.source && world(cue.source.point);
    const center = world(s.planets[cue.to]!.position);
    if (
      (start && visible(start, 100)) ||
      (dest && visible(dest, 100)) ||
      (cue.recall && visible(center, 65))
    )
      paintTransit(g, (now - cue.at) / 1000, cue.recall, start, cue.source, dest, center);
  }
}
