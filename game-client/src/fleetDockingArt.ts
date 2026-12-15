import { rgba } from '../../packages/client/src/holoDraw';
import { drawShipShape } from '../../packages/client/src/shipShapes';
import { CONTACT, smoothStep, type Dock, type DockBadge } from './fleetDocking';
import type { FleetGauge } from './fleetGauge';
import { drawGauge } from './fleetGaugeArt';
import type { Pool } from './fleetSummary';

type Canvas = CanvasRenderingContext2D;
const mint = '#48ffc0';
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

function meters(a: FleetGauge, b: FleetGauge, t: number): FleetGauge {
  if (t >= 1) return b;
  const pool = (from: Pool, to: Pool) => ({
    cur: mix(from.cur, to.cur, t),
    max: mix(from.max, to.max, t),
  });
  const old = a.cargo;
  const cargo = b.cargo;
  return {
    effects: b.effects,
    hull: pool(a.hull, b.hull),
    shield: pool(a.shield, b.shield),
    cargo:
      !cargo || !old
        ? t
          ? cargo
          : old
        : {
            ...cargo,
            capacity: mix(old.capacity, cargo.capacity, t),
            reserved: mix(old.reserved, cargo.reserved, t),
            aloft: mix(old.aloft, cargo.aloft, t),
            used: mix(old.used, cargo.used, t),
            rows: cargo.rows.map((row) => ({
              ...row,
              places: mix(old.rows.find((r) => r.kind === row.kind)?.places ?? 0, row.places, t),
            })),
          },
  };
}

function glint(g: Canvas, x: number, y: number, r: number, strength: number, glow: boolean): void {
  if (strength <= 0) return;
  if (glow) {
    const light = g.createRadialGradient(x, y, 0, x, y, r);
    light.addColorStop(0, rgba(mint, strength * 0.81));
    light.addColorStop(1, rgba(mint, 0));
    g.fillStyle = light;
    g.fillRect(x - r, y - r, 2 * r, 2 * r);
  }
  g.fillStyle = rgba('#edffff', strength);
  g.beginPath();
  g.arc(x, y, 2.4 * strength, 0, Math.PI * 2);
  g.fill();
}

// Draw in the receiver's current screen frame so camera pans move both ends.
// The arrows and wake work along any bearing, including a lane arrival.
function approach(g: Canvas, x: number, y: number, dx: number, dy: number, t: number, u: number) {
  const d = Math.hypot(dx, dy);
  const energy = smoothStep(t / 120) * (1 - smoothStep((t - 345) / 150));
  if (energy > 0 && d > 12) {
    g.save();
    g.translate(x, y);
    g.rotate(Math.atan2(dy, dx));
    g.globalAlpha *= energy;
    const tail = d * (1 - clamp((t - 220) / CONTACT) ** 1.66);
    const head = d * (1 - u);
    for (let j = 1; j <= 10; j++) {
      const k = j / 10;
      g.beginPath();
      g.moveTo(mix(tail, head, k - 0.1), 0);
      g.lineTo(mix(tail, head, k), 0);
      g.lineWidth = 8 * k;
      g.strokeStyle = rgba(mint, 0.1 * k);
      g.stroke();
      g.lineWidth = 2.3 * k;
      g.strokeStyle = rgba(mint, 0.86 * k * k);
      g.stroke();
    }
    for (let j = 0; j < 3; j++) {
      const k = (j / 3 + t / CONTACT) % 1;
      const tip = d / 2 + (0.4 - k) * Math.min(30, d * 0.8);
      g.strokeStyle = rgba(mint, Math.sin(Math.PI * k));
      g.lineWidth = 1.4;
      g.beginPath();
      g.moveTo(tip + 3, -4);
      g.lineTo(tip, 0);
      g.lineTo(tip + 3, 4);
      g.stroke();
    }
    g.restore();
  }
  return { x: x + dx * (1 - u), y: y + dy * (1 - u), distance: d * (1 - u) };
}

function incoming(g: Canvas, dock: Dock, box: DockBadge, t: number, glow: boolean): void {
  const u = clamp((t - 12) / (CONTACT - 12)) ** 1.66;
  const { home } = dock;
  for (const { badge, pose } of dock.incoming) {
    const a = approach(
      g,
      box.ship.x,
      box.ship.y,
      badge.ship.x - home.ship.x,
      badge.ship.y - home.ship.y,
      t,
      u,
    );
    const b = approach(g, box.cx, box.cy, badge.cx - home.cx, badge.cy - home.cy, t, u);
    const hull = smoothStep((a.distance - 5) / 24);
    if (hull > 0) {
      const size = pose.scale * (0.52 + 0.48 * hull);
      g.save();
      g.globalAlpha *= hull;
      g.translate(a.x, a.y);
      g.rotate(pose.angle + Math.PI / 2);
      g.scale(size, size);
      g.translate(-12, -12);
      g.fillStyle = rgba(pose.color, 0.24);
      g.strokeStyle = rgba(pose.color, 0.95);
      drawShipShape(g, pose.shape, pose.detail);
      g.restore();
    }
    const leave = 1 - smoothStep((b.distance - 25) / 34);
    if (leave < 1) {
      const size = 1 - 0.79 * leave;
      const anchor = { x: (a.x - b.x) / size, y: (a.y - b.y) / size };
      g.save();
      g.globalAlpha *= 1 - leave ** 2;
      g.translate(b.x, b.y);
      g.scale(size, size);
      drawGauge(g, 0, 0, anchor, badge.ships, pose.color, badge.model, false, 0, null, false);
      g.restore();
    }
    const fade = smoothStep((CONTACT + 20 - t) / 70);
    glint(g, a.x, a.y, 9, (1 - hull) * fade, glow);
    glint(g, b.x, b.y, 12, leave * fade, glow);
  }
}

// Paint-only copies never enter the hit boxes or the combat damage history.
export function paintDocking(g: Canvas, dock: Dock, box: DockBadge, now: number, glow: boolean) {
  const t = now - dock.start;
  const age = t - CONTACT;
  const { ship, cx, cy } = box;
  g.save();
  g.lineJoin = g.lineCap = 'round';
  if (age < 70) incoming(g, dock, box, t, glow);
  if (age > -60) {
    const sweep = 1 - (1 - clamp(age / 405)) ** 3;
    g.strokeStyle = rgba(mint, clamp(2 * (1 - sweep) * smoothStep((age + 24) / 64)));
    g.lineWidth = 1.4;
    for (const side of [-1, 1]) {
      const x = cx + side * (25 - 6 * sweep);
      g.beginPath();
      g.moveTo(x - side * 4, cy - 12);
      g.lineTo(x, cy - 12);
      g.lineTo(x, cy + 12);
      g.lineTo(x - side * 4, cy + 12);
      g.stroke();
    }
    const flash = smoothStep((age + 60) / 65) * (1 - smoothStep((age - 5) / 240));
    glint(g, ship.x, ship.y, 19, flash, glow);
    const k = clamp((age + 60) / 180);
    const s = 0.2 + k * 0.48;
    glint(g, mix(ship.x, cx, s), mix(ship.y, cy, s), 11, Math.sin(Math.PI * k), glow);
  }
  g.restore();
  return {
    ships: age < -18 ? dock.home.ships : box.ships,
    model: meters(dock.home.model, box.model, smoothStep((age + 14) / 290)),
    pop: Math.sin(Math.PI * clamp((age + 16) / 242)) * 0.077,
  };
}
