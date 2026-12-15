import type { Fleet, GameState } from '../../packages/shared-core/src/index';
import { anchoredPopover } from '../../decisions/anchoredPopover';
import { fleetVeteranGrade } from '../../decisions/veteranMark';
import type { HitBox } from './fleetHitLabels';
import { beginGaugeFrame, gaugeImpact, reserveHitBadges } from './fleetHits';
import { reserveFlightBadge } from './flightTag';
import { data } from './gameData';
import { glowOn } from './graphicsPrefs';
import { viewWidth } from './mapCamera';
import { effectText, gaugeReading, type FleetGauge } from './fleetGauge';
import { activeDock, clearDocking, finishDockFrame, type DockBadge } from './fleetDocking';
import { paintDocking } from './fleetDockingArt';
import { drawGauge, ICON_STEP, ICON_Y } from './fleetGaugeArt';

type Point = { x: number; y: number };
export interface GaugeRequest {
  fleet: Fleet;
  anchor: Point;
  planet: Point | null;
  ships: number;
  selected: boolean;
  color: string;
  clash: number;
  spread: number;
}
type Badge = HitBox & DockBadge;
const boxes = new Map<string, Badge>();
export function fleetBadgeBox(id: string): Badge | null {
  return boxes.get(id) ?? null;
}

function position(q: GaugeRequest, model: FleetGauge, vw: number, vh: number): Badge {
  const { anchor: a, planet, clash, spread } = q;
  const dx = planet ? a.x - planet.x : 0;
  const dy = planet ? a.y - planet.y : 1;
  const len = Math.hypot(dx, dy);
  const reach = 58;
  const half = model.effects.length >= 3 ? 27 : 21;
  const up = model.effects.length ? 38 : 19;
  const down = model.cargo ? 27 : 19;
  const side = Math.abs(clash);
  // Slide outward with the planet arrival animation. On the road the two
  // counters separate horizontally with the ships, even at first contact.
  // Turn along the shorter arc instead of dragging the label through the ship
  // when an incoming fleet takes the upper slot of the formation.
  const turn = len ? Math.atan2(dx, dy) * spread : 0;
  let cx = a.x + reach * (Math.sin(turn) * (1 - side) + clash);
  let cy = a.y + reach * Math.cos(turn) * (1 - side);
  if (a.x >= 0 && a.x <= vw) cx = Math.max(half + 3, Math.min(vw - half - 3, cx));
  if (a.y >= 0 && a.y <= vh) cy = Math.max(up + 3, Math.min(vh - down - 3, cy));
  if (Math.hypot(cx - a.x, cy - a.y) < 38) {
    cy = a.y + (a.y < vh / 2 ? reach : -reach);
  }
  // Stagger close neighbours vertically. At the edge of the overlap the
  // correction starts at zero so the tether follows the orbit continuously.
  for (const other of boxes.values()) {
    const overlap = other.w / 2 + half + 4 - Math.abs(cx - other.cx);
    if (overlap <= 0) continue;
    const top = other.y - down - 3;
    const bottom = other.y + other.h + up + 3;
    if (cy <= top || cy >= bottom) continue;
    const above = bottom + down > vh || (cy < other.cy && top > up);
    const target = above ? top : bottom;
    if (Math.hypot(cx - a.x, target - a.y) > 37) cy += (target - cy) * Math.min(1, overlap / 9);
  }
  return {
    x: cx - half,
    y: cy - up,
    w: 2 * half,
    h: up + down,
    cx,
    cy,
    model,
    ship: a,
    planet,
    ships: q.ships,
    owner: q.fleet.owner,
  };
}

/** Paint after all poses are known. A source may follow the target in fleet order. */
export function drawFleetBadges(
  g: CanvasRenderingContext2D,
  requests: GaugeRequest[],
  s: GameState,
  me: string,
  now: number,
  detailed: boolean,
): void {
  boxes.clear();
  beginGaugeFrame();
  const vw = viewWidth();
  const vh = g.canvas?.clientHeight || Infinity;
  for (const q of requests) {
    const f = q.fleet;
    const model = gaugeReading(s, f, me, data, detailed);
    const box = position(q, model, vw, vh);
    const dock = detailed && f.owner === me ? activeDock(f, now) : undefined;
    const transition = dock && paintDocking(g, dock, box, now, glowOn());
    drawGauge(
      g,
      box.cx,
      box.cy,
      q.anchor,
      transition?.ships ?? q.ships,
      q.color,
      transition?.model ?? model,
      q.selected,
      fleetVeteranGrade(f.units, data),
      gaugeImpact(f.id, model, now),
      glowOn(),
      transition?.pop,
    );
    boxes.set(f.id, box);
    reserveFlightBadge(box.x, box.y, box.w, box.h);
  }
  finishDockFrame(boxes, detailed);
  reserveHitBadges(boxes);
  if (tip) refreshGaugeTip();
}

interface BadgeHit {
  id: string;
  index: number;
}
export function badgeHit(x: number, y: number, touch: boolean): BadgeHit | null {
  let best: BadgeHit | null = null;
  let distance = Infinity;
  for (const [id, b] of boxes) {
    const dx = x - b.cx,
      dy = y - b.cy;
    const n = Math.min(3, b.model.effects.length);
    if (n && Math.abs(dy + ICON_Y) <= (touch ? 12 : 9)) {
      const i = Math.round(dx / ICON_STEP + (n - 1) / 2);
      if (i >= 0 && i < n) return { id, index: i };
    }
    const d = Math.hypot(dx, dy);
    if (
      d < distance &&
      (d <= (touch ? 22 : 19) || (b.model.cargo && Math.abs(dx) <= 21 && dy >= 18 && dy <= 27))
    ) {
      best = { id, index: -1 };
      distance = d;
    }
  }
  return best;
}

interface GaugeTip extends BadgeHit {
  node: HTMLElement;
  canvas: HTMLCanvasElement;
  timer: number;
  effects?: FleetGauge['effects'];
}
let tip: GaugeTip | null = null;
export function dismissGaugeTip(): void {
  if (!tip) return;
  clearTimeout(tip.timer);
  tip.node.remove();
  tip = null;
}
export function clearFleetBadges(): void {
  clearDocking();
  boxes.clear();
  dismissGaugeTip();
}
export function showGaugeTip(
  hit: BadgeHit | null,
  canvas: HTMLCanvasElement,
  touch: boolean,
): void {
  if (tip && hit && tip.id === hit.id && tip.index === hit.index) return refreshGaugeTip();
  dismissGaugeTip();
  if (!hit || hit.index < 0) return;
  if (!boxes.get(hit.id)?.model.effects[hit.index]) return;
  const node = document.createElement('div');
  node.className = 'termtip';
  node.setAttribute('role', 'tooltip');
  node.style.pointerEvents = 'none';
  node.style.whiteSpace = 'pre-line';
  document.body.appendChild(node);
  tip = { ...hit, node, canvas, timer: touch ? window.setTimeout(dismissGaugeTip, 4000) : 0 };
  refreshGaugeTip();
}

// Refresh from the same cached reading as the icon, even with a stationary pointer.
// Retain the original timeout on touch and skip DOM work for unchanged text.
function refreshGaugeTip(): void {
  if (!tip) return;
  const { id, index, node, canvas } = tip;
  const box = boxes.get(id);
  if (!box?.model.effects[index]) return dismissGaugeTip();
  if (box.model.effects === tip.effects) return;
  tip.effects = box.model.effects;
  const items = tip.effects.slice(index, index === 2 ? undefined : index + 1);
  const text = items.map(effectText).join('\n');
  if (node.textContent === text) return;
  node.textContent = text;
  const r = canvas.getBoundingClientRect();
  const at = anchoredPopover(
    { left: r.left + box.x, top: r.top + box.y, width: box.w, height: box.h },
    { width: node.offsetWidth, height: node.offsetHeight },
    { width: innerWidth, height: innerHeight },
  );
  node.style.left = at.left + 'px';
  node.style.top = at.top + 'px';
}
