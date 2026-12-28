import { crossingT, laneRoad, subPolyline, type DomainEvent, type Fleet, type GameState, type RoadPoint } from '../../packages/shared-core/src/index';
import type { ProvincePace } from '../../packages/shared-core/src/state/territoryTravel';
import { smooth } from './roadClash';

type Anchor = RoadPoint & { ang: number };
type Lane = { from: string; to: string; t: number };
type Segment = RoadPoint & { start: number; dx: number; dy: number };

// Only consecutive visible frames share a throttle. No world positions or particles are retained.
const engines = new Map<string, { frame: number; clock: number; power: number }>();
const RETREAT_MS = 2080;
const departures = new Map<string, { at: number; from: string; to: string; departedAt: number }>();

// A haste buff survives a reconnect or a changed order. A take-off flash does not.
export function noteRetreat(s: GameState, me: string, event: DomainEvent, at: number): void {
  const p = event.payload as { owner: string; escaped: boolean; fleetId: string };
  if (p.owner !== me || !p.escaped) return;
  const f = s.fleets[p.fleetId];
  if (!f?.movement || f.owner !== me || f.battleId || (f.retreatHasteUntil ?? 0) <= s.time) return;
  const { from, to, departedAt } = f.movement;
  departures.set(f.id, { at, from, to, departedAt });
}

export function retreatAge(f: Fleet, now: number): number | undefined {
  const start = departures.get(f.id);
  if (!start) return;
  const m = f.movement;
  if (!m || f.battleId || m.from !== start.from || m.to !== start.to ||
      m.departedAt !== start.departedAt || now - start.at >= RETREAT_MS) {
    departures.delete(f.id);
    return;
  }
  return Math.max(0, now - start.at);
}

let frame = 0;
export function beginWakeFrame(now: number): void {
  for (const [id, cue] of departures) if (now - cue.at >= RETREAT_MS) departures.delete(id);
  for (const [id, engine] of engines) if (engine.frame !== frame) engines.delete(id);
  frame++;
}
export function clearWakes(): void {
  engines.clear();
  departures.clear();
}

function throttle(id: string, active: boolean, clock: number): number {
  const target = active ? 1 : 0;
  let engine = engines.get(id);
  if (!engine) {
    engine = { clock, frame, power: target };
    engines.set(id, engine);
  }
  const step = Math.max(0, clock - engine.clock) / 290;
  engine.power += Math.max(-step, Math.min(step, target - engine.power));
  engine.clock = clock;
  engine.frame = frame;
  return smooth(engine.power);
}

/** Walk backwards down the lane from the drawn hull, including its separation on approach.
 * Distances are pixels so that even a slow real-time fleet has a short, readable exhaust. */
export function wakePath(anchor: Anchor, road: readonly RoadPoint[], t: number, scale: number) {
  const past = subPolyline(road, 0, t);
  const segments: Segment[] = [];
  let x = anchor.x, y = anchor.y, start = 0;
  for (let i = past.length - 1; i > 0 && start < 72; i--) {
    const dx = (past[i - 1]!.x - past[i]!.x) * scale;
    const dy = (past[i - 1]!.y - past[i]!.y) * scale;
    const len = Math.hypot(dx, dy);
    if (len < 0.001) continue;
    segments.push({ x, y, start, dx: dx / len, dy: dy / len });
    x += dx;
    y += dy;
    start += len;
  }
  if (!segments.length)
    segments.push({ x, y, start: 0, dx: -Math.cos(anchor.ang), dy: -Math.sin(anchor.ang) });
  return (distance: number, side = 0, out: RoadPoint = { x: 0, y: 0 }) => {
    let i = 0;
    while (i + 1 < segments.length && segments[i + 1]!.start < distance) i++;
    const seg = segments[i]!;
    const d = distance - seg.start;
    out.x = seg.x + seg.dx * d - seg.dy * side;
    out.y = seg.y + seg.dy * d + seg.dx * side;
    return out;
  };
}

export function paintFleetWake(
  cx: CanvasRenderingContext2D, state: GameState, id: string, lane: Lane, anchor: Anchor,
  scale: number, pace: ProvincePace | undefined, color: string, clock: number, phase: number, glow: boolean,
  hullScale: number, now: number,
): void {
  const { from, to, t } = lane;
  const road = laneRoad(state, from, to);
  if (!road) return;
  const point = wakePath(anchor, road, t, scale);
  const power = throttle(id, state.forcedMarch?.[id] === true, clock);
  const speed = pace ? pace(t < crossingT(state, from, to) ? from : to) : 1;
  const length = 10 + speed * (27 + 9 * power);
  const time = clock / 1000 + phase;
  const pulse = 0.94 + 0.05 * Math.sin(time * 13.8) + 0.04 * Math.sin(time * 33);
  // The stern sits about nine units behind the pivot in the 24 × 24 hull box.
  const nozzle = 9 * hullScale;
  const { globalAlpha, globalCompositeOperation, lineCap, lineWidth, strokeStyle, fillStyle } = cx;
  cx.globalCompositeOperation = 'lighter';
  cx.lineCap = 'round';

  // Taper the light behind the hull. No blur filters, per-ship save() or particle timers.
  const origin = point(nozzle);
  // Reuse two points for all vertices of the plume and every spark.
  const a = { x: 0, y: 0 }, b = { x: 0, y: 0 };
  function plume(span: number, width: number, tint: string, alpha: number, offset = 0) {
    const end = point(nozzle + span, offset, b);
    const fade = cx.createLinearGradient(origin.x, origin.y, end.x, end.y);
    fade.addColorStop(0, tint);
    fade.addColorStop(0.52, tint + '91');
    fade.addColorStop(1, tint + '00');
    cx.globalAlpha = globalAlpha * alpha;
    cx.fillStyle = fade;
    cx.beginPath();
    for (const side of [1, -1]) {
      for (let i = 0; i <= 8; i++) {
        const u = side === 1 ? i / 8 : 1 - i / 8;
        point(nozzle + span * u, offset + side * width * (1 - u), a);
        cx.lineTo(a.x, a.y);
      }
    }
    cx.fill();
  }
  if (glow) plume(length, 4 + power, color, 0.22 + 0.12 * power);
  plume(length, 1.34 + 0.34 * power, color, 0.76 * pulse);
  plume(length * 0.62, 0.65 + 0.25 * power, '#eafff6', 0.91);
  if (power > 0) {
    plume(length * 0.74, 1.52, '#ffb05f', 0.36 * power * pulse);
    // Stagger the blue flecks so only a couple are bright at once.
    for (let i = 0; i < 10; i++) {
      const blue = i >= 6;
      const u = (time * (blue ? 1.13 : 1.04) + (blue ? (i - 6) / 4 : i / 6) + 0.07 * Math.sin(i * 19)) % 1;
      const alpha = power * smooth(u / 0.16) * smooth((0.95 - u) / 0.54);
      if (alpha < 0.02) continue;
      const side = i % 2 ? 1 : -1;
      const offset = side * (1.8 + (blue ? 6.4 : 3.5) * u + 0.25 * Math.sin(8 * u + i));
      const d = nozzle + length * (0.05 + 0.95 * u);
      point(d, offset, a);
      point(d + 2 + 0.7 * Math.sin(i * 5), offset + side * 0.18, b);
      cx.globalAlpha = globalAlpha * alpha * (blue ? 0.92 : 0.72);
      cx.lineWidth = blue ? 1.22 : 0.89;
      cx.strokeStyle = blue ? '#398bff' : i % 3 === 2 ? '#afffe0' : '#ffc278';
      cx.beginPath();
      cx.moveTo(a.x, a.y);
      cx.lineTo(b.x, b.y);
      cx.stroke();
    }
  }
  const fleet = state.fleets[id];
  const age = fleet && retreatAge(fleet, now);
  if (age !== undefined) {
    const boost = (0.34 + 0.66 * smooth(age / 140)) * smooth((RETREAT_MS - age) / 1120);
    const span = (32 + 28 * boost) * pulse;
    for (const side of [-1, 0, 1]) {
      const offset = side * 4.7 * hullScale;
      const len = side === 0 ? span : span * 0.72;
      if (glow) plume(len, 4.6, '#2da7fb', 0.5 * boost, offset);
      plume(len, 1.94, '#6edaff', 0.83 * boost, offset);
      plume(len * 0.62, 0.9, '#eaffff', boost, offset);
    }
    cx.save();
    cx.translate(origin.x, origin.y);
    cx.rotate(anchor.ang);
    for (const delay of [0, 190]) {
      const u = (age - delay) / 640;
      if (u < 0 || u >= 1) continue;
      const radius = 6 + 20 * (1 - (1 - u) ** 3);
      cx.globalAlpha = globalAlpha * (1 - u);
      cx.strokeStyle = '#7ce4ff';
      cx.lineWidth = 1.4 - u;
      cx.beginPath();
      cx.ellipse(-u * 10, 0, radius * 0.33, radius, 0, 0, Math.PI * 2);
      cx.stroke();
    }
    for (let i = 0; i < 16; i++) {
      const u = (age - (i % 5) * 29) / 850;
      if (u <= 0 || u >= 1) continue;
      const x = -(1 - (1 - u) ** 3) * (23 + (i * 13) % 31);
      const y = Math.sin(i * 42) * (4 + 19 * u);
      cx.globalAlpha = globalAlpha * (1 - u);
      cx.fillStyle = '#86edff';
      cx.fillRect(x, y, 2.4 - 1.5 * u, 1);
    }
    cx.restore();
  }
  cx.globalAlpha = globalAlpha;
  cx.globalCompositeOperation = globalCompositeOperation;
  cx.lineCap = lineCap;
  cx.lineWidth = lineWidth;
  cx.strokeStyle = strokeStyle;
  cx.fillStyle = fillStyle;
}
