import { drawMobilizationPortrait } from '../../packages/client/src/heroPortraits';
import { rgba } from '../../packages/client/src/holoDraw';
import { drawShipShape, shipPaths, type ShipShapeId } from '../../packages/client/src/shipShapes';
import { glowOn } from './graphicsPrefs';

type Canvas = CanvasRenderingContext2D;
export interface HullPose {
  shape: ShipShapeId;
  angle: number;
  color: string;
  scale: number;
  detail: boolean;
}

const BREAK = 280;
export const LOSS_MS = BREAK + 1520;
const TAU = Math.PI * 2;
const amber = '#ffa14d';
const hot = '#fff2bb';

// Fracture lines partition the same 24×24 vector glyph at every zoom.
// The shared vertices keep the pieces flush at the instant of separation.
const cells = [
  'M0 0H10L8 9 0 7Z',
  'M10 0H15L17 6 11 8 8 9Z',
  'M15 0H24V9L17 6Z',
  'M0 7L8 9 10 14 0 16Z',
  'M8 9L11 8 14 12 10 14Z',
  'M11 8L17 6 18 13 14 12Z',
  'M17 6L24 9V16L18 13Z',
  'M0 16L10 14 7 20 0 19Z',
  'M10 14L14 12 18 13 15 18 7 20Z',
  'M18 13L24 16V24H17L15 18Z',
  'M7 20L15 18 17 24H8Z',
  'M0 19L7 20 8 24H0Z',
];
const centers = [
  [5, 4],
  [12, 4],
  [19, 4],
  [5, 11],
  [11, 11],
  [15, 9],
  [21, 11],
  [5, 17],
  [12, 16],
  [20, 19],
  [12, 21],
  [4, 22],
] as const;
let shards: Path2D[] | undefined;
function vary(i: number): number {
  const x = Math.sin(i * 78.233 + 37.21) * 43758.5453;
  return x - Math.floor(x);
}
function smooth(x: number): number {
  const k = Math.min(1, Math.max(0, x));
  return k * k * (3 - 2 * k);
}
function light(g: Canvas, w: number, h: number, color: string, a: number): void {
  if (a <= 0.005 || !glowOn()) return;
  g.save();
  g.scale(w, h);
  const grad = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, rgba(color, a));
  grad.addColorStop(0.35, rgba(color, a * 0.31));
  grad.addColorStop(1, rgba(color, 0));
  g.fillStyle = grad;
  g.fillRect(-1, -1, 2, 2);
  g.restore();
}

function fracture(g: Canvas, pose: HullPose, age: number, rich: boolean): void {
  g.save();
  g.rotate(pose.angle + Math.PI / 2);
  g.scale(pose.scale, pose.scale);
  g.translate(-12, -12);
  g.fillStyle = rgba(pose.color, 0.25);
  g.strokeStyle = pose.color;
  if (age <= 0) {
    drawShipShape(g, pose.shape, pose.detail);
  } else {
    shards ??= cells.map((path) => new Path2D(path));
    for (const [i, [x, y]] of centers.entries()) {
      const t = age / (1100 + 420 * vary(88 + i));
      if (t >= 1) continue;
      const angle = Math.atan2(y - 12, x - 12) + 0.4 * (vary(23 + i) - 0.5);
      const distance = (1.68 * t - 0.68 * t * t) * (26 + 32 * vary(15 + i));
      const size = 1 - 0.6 * smooth((t - 0.23) / 0.77);
      const path = shards[i]!;
      g.save();
      g.globalAlpha *= 1 - smooth((t - 0.38) / 0.62);
      g.translate(x + Math.cos(angle) * distance, y + Math.sin(angle) * distance);
      g.rotate((i % 2 ? 1 : -1) * (0.4 + 2.6 * vary(i + 9)) * t);
      g.scale(size, size);
      g.translate(-x, -y);
      g.clip(path);
      drawShipShape(g, pose.shape, rich);
      g.clip(shipPaths(pose.shape).hull, 'evenodd');
      g.strokeStyle = rgba('#ffcc86', 0.95 - 0.85 * t);
      g.lineWidth = 1.65;
      g.stroke(path);
      g.restore();
    }
  }
  g.restore();
}

function sparks(g: Canvas, age: number, count: number, reach: number, life: number): void {
  if (age <= 0 || age > life + 50) return;
  for (let i = 0; i < count; i++) {
    const t = (age - 50 * vary(i + 25)) / (life * (0.44 + 0.56 * vary(i + 60)));
    if (t <= 0 || t >= 1) continue;
    const k = 1 - t,
      theta = i * 2.399 + vary(i + 60) * 0.39;
    const d = reach * (0.42 + 0.58 * vary(i + 123)) * (1 - 0.72 * k * k - 0.28 * k);
    const tail = Math.max(0, d - (0.68 + vary(i + 31) * 0.92) * (1.35 + k * k * 15));
    const dx = Math.cos(theta),
      dy = Math.sin(theta);
    g.strokeStyle = rgba(i % 4 ? amber : hot, 0.85 * (1 - smooth((t - 0.25) / 0.75)));
    g.lineWidth = i % 5 ? 1 : 1.5;
    g.beginPath();
    g.moveTo(dx * tail, dy * tail);
    g.lineTo(dx * d, dy * d);
    g.stroke();
  }
}

function ignition(g: Canvas, age: number, x: number, y: number, r: number, rich: boolean): void {
  if (age < 0 || age > 610) return;
  const flash = smooth(age / 48) * (1 - smooth((age - 77) / 243));
  g.save();
  g.translate(x, y);
  light(g, r * 2.3, r * 2.3, '#ff4118', 0.82 * smooth(age / 40) * (1 - smooth((age - 130) / 480)));
  light(g, r * 2.8, r * 0.13, amber, flash);
  light(g, r * 0.58, r * 0.58, hot, flash);
  // A sharp core remains legible on phones with bloom off.
  g.fillStyle = rgba(hot, flash);
  g.beginPath();
  g.arc(0, 0, r * 0.21 * flash, 0, TAU);
  g.fill();
  g.fillRect(-r * flash, -0.55, r * 2 * flash, 1.1);
  if (r < 20 && rich) sparks(g, age, 8, 24, 450);
  g.restore();
}

export function paintFleetLoss(
  g: Canvas,
  pose: HullPose,
  point: { x: number; y: number },
  age: number,
  rich: boolean,
): void {
  if (age < 0 || age >= LOSS_MS) return;
  const t = age - BREAK;
  g.save();
  g.translate(point.x, point.y);
  g.lineCap = 'round';
  g.setLineDash([]);
  fracture(g, pose, t, rich);
  g.globalCompositeOperation = 'lighter';
  const scale = pose.detail ? 0.72 + 0.26 * pose.scale : 0.52;
  g.scale(scale, scale);
  g.save();
  g.rotate(pose.angle);
  ignition(g, age, 7, 0, 10, rich);
  ignition(g, age - 135, -6, -5, 12, rich);
  g.restore();
  if (t >= 0) {
    ignition(g, t, 0, 0, 28, rich);
    sparks(g, t, rich ? 25 : 10, 70, 1020);
    if (t < 670) {
      const r = 4 + 43 * (1 - (1 - t / 840) ** 3);
      g.lineWidth = 1.3;
      g.strokeStyle = rgba('#ff8743', 0.83 * smooth(t / 50) * (1 - smooth((t - 140) / 530)));
      for (let i = 0; i < 5; i++) {
        const a = (i * TAU) / 5 + 0.08;
        g.beginPath();
        g.arc(0, 0, r, a, a + 0.56);
        g.stroke();
      }
    }
  }
  g.restore();
}

export interface HeroEmblem {
  archetype?: string;
  commander?: string;
  dx: number;
  dy: number;
}

export const HERO_LOSS_MS = 1000;

/** Fade the face intact. Only the six arcs of the golden seal break away.
 * A surviving fleet is already drawn underneath at its new strength. */
export function paintHeroLoss(
  g: Canvas,
  emblem: HeroEmblem,
  point: { x: number; y: number },
  age: number,
  flagship?: HullPose,
): void {
  if (age < 0 || age >= HERO_LOSS_MS) return;
  g.save();
  g.translate(point.x, point.y);
  g.lineCap = 'round';
  g.setLineDash([]);
  if (flagship) {
    // Reuse the exact hull paths, with a shorter drift than a whole fleet explosion.
    g.save();
    g.globalAlpha *= 1 - smooth((age - 100) / 760);
    fracture(g, { ...flagship, color: age < 110 ? hot : amber }, age * 0.63, flagship.detail);
    sparks(g, age, 13, 35, 760);
    g.restore();
  }

  g.translate(emblem.dx, emblem.dy);
  if (age < 420) {
    g.save();
    g.globalAlpha *= 1 - smooth((age - 15) / 405);
    drawMobilizationPortrait(g, emblem.archetype, 0, 0, 17, emblem.commander);
    g.fillStyle = '#082431b8';
    for (let j = -13; j <= 13; j += 3) {
      const w = Math.sqrt(17 * 17 - j * j);
      g.fillRect(-w, j, w * 2, 1.5);
    }
    g.restore();
  }

  const u = 1 - (1 - age / HERO_LOSS_MS) ** 3;
  const alpha = 1 - smooth((age - 160) / 670);
  for (let i = 0; i < 6; i++) {
    const a = (i * TAU) / 6;
    const distance = u * (10 + 9 * vary(5 * i));
    g.save();
    g.translate(Math.cos(a) * distance, Math.sin(a) * distance * 0.75);
    g.rotate((i % 2 ? 1 : -1) * 0.66 * u);
    g.strokeStyle = rgba('#ffc261', alpha);
    for (const r of [17, 19]) {
      const arc = r === 17 ? 0.48 : 0.37;
      g.lineWidth = r === 17 ? 1.42 : 0.72;
      g.beginPath();
      g.arc(0, 0, r, a - arc, a + arc);
      g.stroke();
    }
    g.restore();
  }
  sparks(g, age, 22, 34, 860);
  const flash = smooth(age / 89) * (1 - smooth((age - 125) / 195));
  light(g, 27, 2, '#ffc261', flash);
  light(g, 7, 7, hot, flash);
  g.restore();
}
