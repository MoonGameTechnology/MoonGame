import { rgba } from '../../packages/client/src/holoDraw';
import { blitGlow, TAU } from './mapPalette';

type Canvas = CanvasRenderingContext2D;
const GOLD = '#ffc261';
const HOT = '#ff685d';
const WHITE = '#efffff';
const DELAY = 215;
const LIFE = 950;
export const MINE_FLASH_MS = LIFE + DELAY * 2;

// Each spark follows its own fixed trajectory across frames. No particle queue.
const sparks = Array.from({ length: 26 }, (_, i) => ({
  direction: ((i * 13.371) % 1) - 0.5,
  reach: 0.28 + 0.72 * ((i * 7.873) % 1),
  life: 0.42 + 0.58 * ((i * 5.617) % 1),
}));
const centres = [
  { x: 10, y: 0, direction: -1.3, radius: 25 },
  { x: 0, y: 6, direction: 1.7, radius: 29 },
  { x: -10, y: -4, direction: -2.5, radius: 33 },
];

function stroke(c: Canvas, color: string, width: number, alpha: number) {
  c.strokeStyle = rgba(color, alpha);
  c.lineWidth = width;
  c.stroke();
}

function burst(c: Canvas, i: number, age: number, rich: boolean) {
  const { x, y, radius, direction } = centres[i]!;
  const u = age / LIFE;
  const r = radius * (1 - (1 - u) ** 3);
  const a = (1 - u) ** 1.4;
  const spike = Math.max(0, 1 - age / 350);
  if (rich) {
    blitGlow(HOT, x, y, radius * 1.35, 0.62 * a);
    blitGlow(GOLD, x, y, radius * 0.68, 0.8 * (1 - u) ** 4);
    blitGlow(WHITE, x, y, radius * 0.31, 0.94 * spike);
  }
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  stroke(c, HOT, 1.25, 0.77 * a);
  for (let j = 0; j < 8; j++) {
    const ang = (j * TAU) / 8 + u * 0.12;
    c.beginPath();
    c.arc(x, y, r * 0.87, ang, ang + 0.17 + 0.39 * sparks[j + i]!.reach);
    stroke(c, GOLD, 0.9, a * 0.8);
    if (!rich) continue;
    c.beginPath();
    c.arc(x, y, r * 0.53, ang + 0.27, ang + 0.66);
    stroke(c, HOT, 2.4, a * 0.85);
  }
  c.beginPath();
  c.moveTo(x - radius * spike, y);
  c.lineTo(x + radius * spike, y);
  stroke(c, WHITE, 1.2, spike);
  for (let j = 0; j < (rich ? sparks.length : 7); j++) {
    const spark = sparks[j]!;
    const fan = j % 3 === 0;
    const p = age / (spark.life * (fan ? 550 : 830));
    if (p >= 1) continue;
    const theta = direction + spark.direction * (fan ? 1.5 : TAU);
    const dx = Math.cos(theta), dy = Math.sin(theta);
    const d = (fan ? 52 : radius * 1.34) * spark.reach * (1 - (1 - p) ** 3);
    const tail = Math.max(0, d - (3 + 9 * spark.life) * (1 - p) ** 1.5);
    c.beginPath();
    c.moveTo(x + tail * dx, y + tail * dy);
    c.lineTo(x + d * dx, y + d * dy);
    stroke(c, j % 4 ? GOLD : WHITE, j % 4 ? 0.75 : 1.3, 0.92 * (1 - p * p));
  }
}

/** Three visual beats of a single hit, in the visible hull's frame. */
export function paintMineCascade(c: Canvas, age: number, moving: boolean, rich: boolean) {
  if (!moving) {
    c.beginPath();
    c.arc(0, 0, 19, 0, TAU);
    stroke(c, GOLD, 2, 0.9 * (1 - age / MINE_FLASH_MS));
    return;
  }
  c.globalCompositeOperation = 'lighter';
  for (let i = 0; i < centres.length; i++) {
    const elapsed = age - i * DELAY;
    if (elapsed >= 0 && elapsed < LIFE) burst(c, i, elapsed, rich);
  }
}
