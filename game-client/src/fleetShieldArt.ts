import { blitGlow, rgba } from '../../packages/client/src/holoDraw';

type Canvas = CanvasRenderingContext2D;
const ICE = '#65ddff';
const BLUE = '#309bff';
const WHITE = '#d6faff';
const TAU = Math.PI * 2;
const clamp = (x: number) => Math.min(1, Math.max(0, x));
const smooth = (x: number) => clamp(x) ** 2 * (3 - 2 * clamp(x));
const vary = (i: number) => (((Math.sin(187.34 * i + 16.81) * 32145.843) % 1) + 1) % 1;

function rim(g: Canvas, radius: number, strength: number): void {
  if (strength <= 0) return;
  g.beginPath();
  g.arc(0, 0, radius, 0, TAU);
  g.lineWidth = 3.2;
  g.strokeStyle = rgba(BLUE, strength * 0.26);
  g.stroke();
  g.fillStyle = rgba(ICE, strength * 0.075);
  g.fill();
  g.lineWidth = 1;
  g.strokeStyle = rgba(ICE, strength);
  g.stroke();
}

// Local origin is the fleet. Incoming fire arrives from negative X, as for
// the ordinary honeycomb. Build one path per propagation step, shared by hits.
let cracks: Path2D[] | undefined;
function fracturePaths(): Path2D[] {
  const paths = Array.from({ length: 10 }, () => new Path2D());
  for (let j = -3; j <= 3; j++) {
    const a = j * 0.425;
    let x = -23,
      y = 0;
    for (const [i, path] of paths.entries()) {
      path.moveTo(x, y);
      const r = 4 + 4.55 * i,
        offset = 5 * vary(i * 31 + (j + 3) * 951) - 2.5;
      x = -23 + r * Math.cos(a) - offset * Math.sin(a);
      y = r * Math.sin(a) + offset * Math.cos(a);
      path.lineTo(x, y);
      if (i % 2 === 0) path.lineTo(x + 5 * Math.cos(a + 1), y + 5 * Math.sin(a + 1));
    }
  }
  return paths;
}

export function paintShieldFracture(g: Canvas, t: number, glow: boolean): void {
  const strength = 1 - smooth((t - 0.26) / 0.3);
  rim(g, 23, strength);
  if (strength > 0) {
    g.save();
    g.beginPath();
    g.arc(0, 0, 23.5, 0, TAU);
    g.clip();
    for (const [i, path] of (cracks ??= fracturePaths()).entries()) {
      const life = smooth((t - 0.023 * i) / 0.04) * (1 - smooth((t - 0.21 - 0.014 * i) / 0.25));
      if (!life) continue;
      if (glow) {
        g.strokeStyle = rgba(BLUE, 0.32 * life);
        g.lineWidth = 2.7;
        g.stroke(path);
      }
      g.strokeStyle = rgba(WHITE, life);
      g.lineWidth = 0.88;
      g.stroke(path);
    }
    g.restore();
  }
  if (glow) {
    blitGlow(g, 2, ICE, -23, 0, 18, 1 - smooth(t / 0.29));
    blitGlow(g, 2, BLUE, 0, 0, 23, smooth((t - 0.15) / 0.13) * strength);
  }
  for (let i = 0; i < 32; i += glow ? 1 : 2) {
    const q = clamp((t - 0.18 - vary(i) * 0.15) / (0.54 + 0.37 * vary(i + 8)));
    if (!q || q >= 1) continue;
    const a = (TAU * (i + vary(i))) / 32;
    const r = 21 + (8 + 22 * vary(i + 52)) * (1 - (1 - q) ** 3);
    const x = r * Math.cos(a) + 7 * q,
      y = r * Math.sin(a) * 0.87;
    const size = (1.5 + 3.6 * vary(i * 8)) * (1 - q);
    const dx = Math.cos(a + i + 6 * q) * size,
      dy = Math.sin(a + i + 6 * q) * size;
    g.beginPath();
    g.moveTo(x - dx, y - dy);
    g.lineTo(x + 0.48 * dy, y - 0.48 * dx);
    g.lineTo(x + dx, y + dy);
    g.closePath();
    g.strokeStyle = rgba(i % 4 ? ICE : WHITE, 1 - q);
    g.lineWidth = 0.65;
    g.stroke();
  }
}

const particles = Array.from({ length: 54 }, (_, i) => ({
  offset: vary(i) * 1.16,
  angle: (i * TAU) / 54,
  reach: 18 + 11 * vary(i + 3),
}));

/** Ornament only. The gauge continues to show the actual current charge. */
export function paintShieldRecovery(
  g: Canvas,
  at: { x: number; y: number },
  t: number,
  glow: boolean,
): void {
  const life = smooth(t / 0.19) * (1 - smooth((t - 1.69) / 0.66));
  if (life <= 0) return;
  g.save();
  g.translate(at.x, at.y);
  g.globalCompositeOperation = 'lighter';
  g.globalAlpha *= life;
  g.lineCap = 'round';
  rim(g, 22.5, smooth(t / 1.77) * 0.68);
  g.lineWidth = 0.85;
  g.strokeStyle = ICE;
  g.beginPath();
  for (const p of particles) {
    const k = clamp((t - p.offset) / 0.65);
    if (!k) continue;
    const a = p.angle + (1 - k) ** 2 * 1.35;
    const d = 23 + (1 - k) ** 2 * p.reach;
    const flat = 0.72 + 0.28 * k;
    const x = Math.cos(a) * d,
      y = Math.sin(a) * d * flat;
    const tail = a + 0.17 * (1 - k);
    if (k < 1) {
      g.moveTo(Math.cos(tail) * (d + 4), Math.sin(tail) * (d + 4) * flat);
      g.lineTo(x, y);
      if (glow) blitGlow(g, 2, ICE, x, y, 4, k * 0.77);
    } else {
      g.moveTo(23 * Math.cos(a - 0.041), 23 * Math.sin(a - 0.041));
      g.arc(0, 0, 23, a - 0.041, a + 0.041);
    }
  }
  g.stroke();
  g.strokeStyle = WHITE;
  for (let i = 0; i < 3; i++) {
    const a = TAU * (smooth(t / 1.85) + i / 3);
    g.beginPath();
    g.arc(0, 0, 26, a - 0.53, a);
    g.stroke();
    if (glow) blitGlow(g, 2, ICE, 26 * Math.cos(a), 26 * Math.sin(a), 6, 0.9);
  }
  g.restore();
}
