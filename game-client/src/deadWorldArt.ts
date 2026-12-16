import { glowOn } from './graphicsPrefs';
import { smooth } from './roadClash';

type Pair = [number, number];
type Point = { x: number; y: number };
type Context = CanvasRenderingContext2D;
const { sin, cos, PI: pi } = Math,
  tau = pi * 2;
const step = (a: number, b: number, x: number) => smooth((x - a) / (b - a));
const xy = (a: number, r: number): Pair => [cos(a) * r, sin(a) * r];
const noise = (k: number) => {
  const x = sin(k * 37.529 + 1.79) * 6639.917;
  return x - Math.floor(x);
};
const stone = [
  '#a1b9c8',
  '#c4d8e2',
  '#8496a0',
  '#27323c',
  '#4f5c64',
  '#20252c',
  '#9daab1',
] as const;
const ember = [
  '#ff9b7c',
  '#ffe2c6',
  '#ff392c',
  '#931f21',
  '#46292e',
  '#171a25',
  '#ff9188',
] as const;

function trace(g: Context, pts: Pair[], end = false) {
  g.beginPath();
  for (const point of pts) g.lineTo(...point);
  if (end) g.closePath();
}

/** The three plates use the same cuts in reverse order on adjoining faces.
 *  Only an active fracture needs to redraw them. Settled worlds share two sprites. */
function drawPlates(g: Context, red: boolean, p: number, rich: boolean) {
  const [ink, hot, glow, seam, lite, dark, wire] = red ? ember : stone;
  const cuts = red ? [-0.94, 1.5, 2.86] : [-1.42, 0.51, 2.77];
  const ball = red ? 16 : 15;
  const hotness = 1 - step(0.14, 1.07, p),
    open = 1 - (1 - step(0.036, 0.76, p)) ** 4;
  const hub: Pair = [1, -1.7];
  const angle = (i: number) => cuts[i % 3]! + (i >= 3 ? tau : 0);
  g.lineJoin = 'round';
  g.lineCap = 'round';
  g.setLineDash([]);
  const stroke = (color: string, a: number, width: number) => {
    const old = g.globalAlpha;
    g.globalAlpha *= a;
    g.strokeStyle = color;
    g.lineWidth = width;
    g.stroke();
    g.globalAlpha = old;
  };
  const fill = (color: string | CanvasGradient, a = 1) => {
    const old = g.globalAlpha;
    g.globalAlpha *= a;
    g.fillStyle = color;
    g.fill();
    g.globalAlpha = old;
  };
  const aura = (x: number, y: number, radius: number, color: string, a: number) => {
    if (!rich) return;
    const bg = g.createRadialGradient(x, y, 0, x, y, radius);
    bg.addColorStop(0, color);
    bg.addColorStop(0.45, color + '61');
    bg.addColorStop(1, color + '00');
    g.beginPath();
    g.arc(x, y, radius, 0, tau);
    fill(bg, a);
  };
  function slice(i: number) {
    const a = angle(i),
      b = angle(i + 1),
      mid = (a + b) / 2;
    const d = (red ? [10, 18, 14][i]! : 5.2) * open;
    const v = xy(mid + (red ? [0.05, 0.2, -0.08][i]! : 0), d);
    g.save();
    g.translate(...v);
    g.rotate([-0.022, 0.032, -0.054][i]! * (red ? 5.8 : 2.2) * open);
    g.scale(ball / 20, ball / 20);
    const ray = (j: number) => {
      const dir = angle(j),
        [x, y] = xy(dir, 20);
      const points = [hub];
      for (let k = 1; k < 7; k++) {
        const w = k / 7,
          off = (noise((j % 3) * 999 + k * 5) - 0.5) * 3.9;
        points.push([
          hub[0] * (1 - w) + x * w - sin(dir) * off,
          hub[1] * (1 - w) + y * w + cos(dir) * off,
        ]);
      }
      points.push([x, y]);
      return points;
    };
    const left = ray(i),
      right = ray(i + 1);
    const edge = [...left.slice(1).reverse(), ...right];
    const contour = () => {
      trace(g, edge);
      g.arc(0, 0, 20, b, a, true);
      g.closePath();
    };
    const depth = xy(mid + pi, (red ? 3.6 : 2.1) * open);
    const base = edge.map<Pair>(([x, y]) => [x + depth[0], y + depth[1]]);
    trace(g, [...base, ...edge.slice().reverse()], true);
    fill(seam);
    stroke(glow, 0.76, 0.58);
    for (let k = 1; k < base.length; k++) {
      trace(g, [edge[k - 1]!, edge[k]!, base[k]!, base[k - 1]!], true);
      fill(glow, 0.15 + 0.65 * noise(k + 8 * i));
      trace(g, [edge[k]!, base[k - 1]!, base[k]!], true);
      fill(ink, noise(i * 78 + k) * 0.5);
    }
    contour();
    const bg = g.createLinearGradient(-9, -17, 8, 17);
    bg.addColorStop(0, lite);
    bg.addColorStop(0.7, dark);
    bg.addColorStop(1, '#0a111c');
    fill(bg);
    g.save();
    g.clip();
    if (red) aura(...hub, 21, glow, 0.23 + hotness * 0.58);
    if (!red) {
      // Low-poly facets around the sphere. The upper left is the lit side.
      for (let j = 0; j < 9; j++) {
        const d = a + ((b - a) * j) / 9,
          m = d + (b - a) / 9;
        const l = xy(d, 20),
          r = xy(m, 20),
          j0 = xy(d, 9 + 4 * noise(j + i)),
          j1 = xy(m, 9 + 4 * noise(j + 1 + i));
        const sun = 0.5 - 0.5 * cos(d - 0.78);
        trace(g, [l, r, j0], true);
        fill('#c4d8e2', (0.08 + 0.27 * noise(21 + j)) * sun);
        trace(g, [r, j1, j0], true);
        fill('#0d1b29', 0.06 + noise(33 + j) * 0.2);
        trace(g, [j0, j1, hub], true);
        fill('#a1b9c8', 0.03 + 0.16 * sun * noise(j + 1));
      }
    }
    g.save();
    g.rotate(0.26);
    for (const j of [0.34, 0.7, 0.92]) {
      g.beginPath();
      g.ellipse(0, 0, 20 * j, 20, 0, 0, tau);
      stroke(wire, 0.39, 0.66);
    }
    for (let j = -2; j <= 2; j++) {
      const radius = Math.sqrt(400 - 56 * j * j);
      g.beginPath();
      g.ellipse(0, j * 7.45, radius, radius * 0.19, 0, 0, pi);
      stroke(wire, 0.48, 0.68);
    }
    trace(g, [
      [0, -20],
      [0, 20],
    ]);
    stroke(wire, 0.44, 0.7);
    g.restore();
    for (let j = 0; j < 3; j++) {
      const k = [3, 9, 12][j]!,
        [x, y] = edge[k]!,
        u = mid + (j - 1) * 0.49;
      const path: Pair[] = [[x, y]];
      let m = x,
        z = y;
      for (let s = 0; s < 4; s++) {
        const dr = u + (noise(i * 78 + j * 6 + s) - 0.5) * 1.77;
        m += 2.6 * cos(dr);
        z += 2.6 * sin(dr);
        path.push([m, z]);
      }
      trace(g, path);
      stroke(glow, 0.32, 1.65);
      stroke(ink, 0.83, 0.62);
    }
    trace(g, edge);
    stroke(glow, 0.09, 8);
    stroke(glow, 0.21, 4);
    g.restore();
    contour();
    stroke(wire, 0.84, 1.02);
    g.beginPath();
    g.arc(0, 0, 18.3, a + 0.06, b - 0.06);
    stroke(wire, 0.38, 0.53);
    trace(g, edge);
    stroke(glow, 0.24, 2.55);
    stroke(hot, 0.87, 0.94);
    g.restore();
  }

  function belt(front: boolean) {
    if (red) return;
    g.save();
    g.rotate(-0.43);
    for (const j of [0, 1, 2]) {
      const a = (front ? 0 : pi) + 0.17 + j * 0.025;
      g.beginPath();
      g.ellipse(0, 0, 39 + 4 * j, 10 + j * 1.4, 0, a, a + pi - 0.3);
      stroke(wire, [0.32, 0.21, 0.36][j]!, 0.48);
    }
    for (let i = 0; i < 99; i++) {
      const k = i + 1001,
        a = k * 2.39996323;
      if (sin(a) > 0 !== front) continue;
      const d = 43 + 12 * (noise(k * 37) - 0.5);
      const r = noise(k * 23);
      chip(
        g,
        d * cos(a),
        d * 0.27 * sin(a) + (noise(k * 51) - 0.5) * 3.2,
        0.27 + 1.54 * r ** 3,
        a + 1.52,
        false,
        0.57 + r * 0.39,
      );
    }
    g.restore();
  }
  g.save();
  g.globalAlpha *= step(-0.02, 0.18, p);
  if (red) aura(0, 0, 34, glow, 0.06 + 0.27 * hotness);
  belt(false);
  g.save();
  const scl = 1 + 0.38 * (1 - open);
  g.scale(scl, scl);
  for (let i = 0; i < 3; i++) slice(i);
  g.restore();
  if (red)
    for (let k = 1; k <= 26; k++) {
      const [x, y] = xy(noise(k + 628) * tau, (4 + noise(k + 265) * 21) * open);
      chip(g, x, y, 0.29 + 1.23 * noise(k + 118), k * 3, true, 0.78);
    }
  belt(true);
  g.restore();
}

function chip(
  g: Context,
  x: number,
  y: number,
  w: number,
  rot: number,
  red: boolean,
  alpha: number,
) {
  const [ink, hot, glow, , , dark, wire] = red ? ember : stone;
  const h = w * 0.63;
  g.save();
  g.translate(x, y);
  g.rotate(rot);
  g.globalAlpha *= alpha;
  if (w < 0.93) {
    g.fillStyle = wire;
    g.fillRect(-w, -h, 2 * w, 2 * h);
  } else {
    const points: Pair[] = [
      [-w, -h * 0.19],
      [-w * 0.57, -h],
      [w * 0.32, -h * 0.72],
      [w, h * 0.3],
      [w * 0.21, h],
      [-w * 0.53, h * 0.8],
    ];
    trace(g, points, true);
    g.fillStyle = red ? dark : '#354855';
    g.fill();
    g.lineWidth = 0.59;
    g.strokeStyle = wire;
    g.stroke();
    trace(g, [points[0]!, points[1]!, points[2]!, [0.13 * w, 0.14 * h]], true);
    g.fillStyle = ink + '85';
    g.fill();
    trace(g, [points[2]!, points[3]!, points[4]!, [0.13 * w, 0.14 * h]], true);
    g.fillStyle = glow + '4d';
    g.fill();
    trace(g, points.slice(0, 3));
    g.strokeStyle = hot + 'a6';
    g.stroke();
  }
  g.restore();
}

const sprites = new Map<number, HTMLCanvasElement>();
function sprite(red: boolean, rich: boolean) {
  const key = red ? (rich ? 2 : 1) : 0;
  let image = sprites.get(key);
  if (!image) {
    image = document.createElement('canvas');
    image.width = image.height = 324;
    const g = image.getContext('2d')!;
    g.setTransform(3, 0, 0, 3, 162, 162);
    drawPlates(g, red, 2, rich);
    sprites.set(key, image);
  }
  return image;
}

type Province = readonly (readonly [number, number])[];
type View = { k: number; tx: number; ty: number };

/** Coordinates are local to the node. Scatter in the map layer's baked space,
 *  so crossing a zoom threshold does not re-roll the field. Clip before drawing. */
function scatter(
  g: Context,
  c: Point,
  poly: Province,
  view: View,
  scale: number,
  red: boolean,
  p: number,
  time: number,
  seed: number,
) {
  let reach = 0;
  g.save();
  g.beginPath();
  for (const [x, y] of poly) {
    const dx = x * view.k + view.tx - c.x,
      dy = y * view.k + view.ty - c.y;
    g.lineTo(dx, dy);
    reach = Math.max(reach, dx * dx + dy * dy);
  }
  g.closePath();
  g.clip();
  const range = Math.sqrt(reach);
  const alpha = step(32, 95, range) * step(0, 0.27, p);
  if (alpha > 0) {
    for (let i = 0; i < 52; i++) {
      const k = i + seed;
      const drift = sin(0.7 * time + k * 5);
      const spread = 1 - (1 - step(-0.07, 0.59 + noise(k * 39) * 0.42, p)) ** 2;
      const a = tau * noise(k * 17 + 1) + 0.018 * drift;
      const distance = range * (0.22 + 0.66 * noise(k * 99 + 12) + 0.007 * drift);
      const [x, y] = xy(a, distance * spread);
      if (distance < scale * (red ? 35 : 22) || (x > 30 * scale && Math.abs(y + 3) < 10)) continue;
      const w = scale * (0.48 + (red ? 2.45 : 3.1) * noise(k * 13 + 1) ** 2);
      chip(
        g,
        x,
        y,
        w,
        a + 4 * noise(k * 39) + 0.23 * drift + (1 - spread) * 3,
        red,
        alpha * (red ? 0.78 : 0.61),
      );
    }
  }
  g.restore();
}

export function paintDeadWorld(
  g: Context,
  c: Point,
  scale: number,
  red: boolean,
  age: number | undefined,
  time: number,
  poly: Province | undefined,
  view: View,
  seed: number,
): void {
  const p = age === undefined ? 2 : age - 0.84;
  if (p < 0) return;
  const rich = glowOn();
  g.save();
  g.translate(c.x, c.y);
  if (poly && poly.length > 2 && scale > 0.55) scatter(g, c, poly, view, scale, red, p, time, seed);
  g.scale(scale, scale);
  if (red && p < 1.07) drawPlates(g, true, p, rich);
  else g.drawImage(sprite(red, rich), -54, -54, 108, 108);
  if (!red && time > 0 && scale > 0.75) {
    // Small travelling glints on the near side of the belt.
    g.rotate(-0.43);
    for (let i = 0; i < 12; i++) {
      const a = (i * 2.39996 + time * 0.09) % tau;
      if (sin(a) > 0)
        chip(g, 43 * cos(a), 11.61 * sin(a), 0.8 + (i % 3) * 0.38, a, false, 0.64 * sin(a));
    }
  }
  g.restore();
}
