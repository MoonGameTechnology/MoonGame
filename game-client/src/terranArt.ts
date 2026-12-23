import { SPHERE_PERIOD_MS } from '../../packages/client/src/holoSphere';
import { clamp, noise, TAU } from './regionalBrush';

// One column per frame, twice the cadence of the eight repeating wire sectors.
const WIDTH = 256;
const HEIGHT = WIDTH / 2;
const TILE = 80; // Max diameter of 40 CSS pixels at double density.
const { abs, sin, cos, sqrt, round, max, floor } = Math;

export function terranFrame(ms: number): number {
  return floor((ms * WIDTH) / SPHERE_PERIOD_MS) & (WIDTH - 1);
}

// Longitude, latitude, radii and tilt of the overlapping land masses.
// Each coast wraps around the date line, independently of camera position.
const plates = (
  [
    [0.148, 0.286, 0.093, 0.149, 0.38],
    [0.183, 0.407, 0.085, 0.081, -0.43],
    [0.225, 0.49, 0.032, 0.069, -0.62],
    [0.246, 0.607, 0.062, 0.157, 0.21],
    [0.255, 0.57, 0.076, 0.084, 0.42],
    [0.287, 0.222, 0.035, 0.086, 0.32],
    [0.407, 0.401, 0.053, 0.069, -0.28],
    [0.453, 0.505, 0.068, 0.103, 0.38],
    [0.47, 0.605, 0.037, 0.103, -0.2],
    [0.44, 0.303, 0.041, 0.077, 0.29],
    [0.54, 0.314, 0.11, 0.105, -0.2],
    [0.61, 0.305, 0.077, 0.079, -0.4],
    [0.543, 0.422, 0.046, 0.09, 0.13],
    [0.605, 0.45, 0.037, 0.055, 0.65],
    [0.652, 0.636, 0.052, 0.059, -0.11],
    [0.795, 0.348, 0.084, 0.123, -0.25],
    [0.849, 0.419, 0.072, 0.077, 0.38],
    [0.79, 0.537, 0.052, 0.114, 0.21],
    [0.749, 0.655, 0.044, 0.055, -0.5],
    [0.922, 0.685, 0.081, 0.099, -0.26],
    [0.935, 0.363, 0.035, 0.069, -0.86],
    [0.025, 0.538, 0.036, 0.083, -0.23],
    [0.075, 0.651, 0.058, 0.056, 0.2],
    [0.35, 0.747, 0.019, 0.04, -0.7],
  ] as const
).map(([x, y, a, b, r]) => ({ x, y, a, b, c: cos(r), s: sin(r) }));

function relief() {
  const rand = noise(70219);
  const samples = Float32Array.from({ length: 256 * 256 }, () => rand(-1, 1));
  const smooth = (t: number) => t * t * (3 - 2 * t);
  function field(x: number, y: number, period: number, row: number) {
    const u = x * period,
      v = y * period * 0.5 + row;
    const a = floor(u) & (period - 1),
      b = (a + 1) & (period - 1);
    const c = (floor(v) & 255) * 256,
      d = ((floor(v) + 1) & 255) * 256;
    const dx = smooth(u - floor(u)),
      dy = smooth(v - floor(v));
    return (
      ((1 - dx) * samples[c + a]! + dx * samples[c + b]!) * (1 - dy) +
      ((1 - dx) * samples[d + a]! + dx * samples[d + b]!) * dy
    );
  }
  const map = new Float32Array(WIDTH * HEIGHT);
  for (let j = 0; j < HEIGHT; j++)
    for (let i = 0; i < WIDTH; i++) {
      const x = i / WIDTH,
        y = j / HEIGHT;
      const a =
        x + 0.024 * field(x, y, 8, 51) + 0.01 * field(x, y, 16, 39) + 0.0045 * field(x, y, 32, 34);
      const b =
        y + 0.046 * field(x, y, 8, 40) + 0.016 * field(x, y, 32, 11) + 0.004 * field(x, y, 64, 2);
      let extent = -1;
      for (const p of plates) {
        const u = a - p.x - round(a - p.x),
          v = b - p.y;
        if (abs(u) > 0.21 || abs(v) > 0.23) continue;
        const dx = (u * p.c + v * p.s * 0.5) / p.a,
          dy = (v * p.c - 2 * u * p.s) / p.b;
        extent = max(extent, 1 - sqrt(dx * dx + dy * dy));
      }
      const detail =
        0.108 * field(x, y, 64, 30) + 0.064 * field(x, y, 128, 57) + 0.042 * field(x, y, 256, 72);
      map[j * WIDTH + i] = max(
        0.68 * extent + 0.21 * field(x, y, 16, 18) + 0.15 * field(x, y, 32, 60) + detail,
        (y - 0.927) * 9 + 0.26 * field(x, y, 16, 92) + detail,
      );
    }
  return map;
}

// Inverse of holoSphere's tilted orthographic projection. Each visible pixel
// only needs a longitude shift to sample a new frame, including the meridians.
function projection() {
  const pixels = [];
  for (let j = 0; j < TILE; j++)
    for (let i = 0; i < TILE; i++) {
      const x = (2 * i + 1) / TILE - 1,
        y = (2 * j + 1) / TILE - 1;
      const r2 = x * x + y * y;
      if (r2 >= 1) continue;
      const z = sqrt(1 - r2),
        vx = x * cos(0.18) - y * sin(0.18),
        vy = x * sin(0.18) + y * cos(0.18);
      const lat = Math.asin(vy * cos(0.3) + z * sin(0.3)),
        lon = Math.atan2(vx, z * cos(0.3) - vy * sin(0.3));
      const u = (lon / TAU) * WIDTH,
        v = (lat / Math.PI + 0.5) * HEIGHT;
      const row = floor(v);
      const parallel = (lat * 6) / Math.PI;
      const light = (0.6 + 0.4 * clamp(0.55 * z - 0.52 * x - 0.4 * y + 0.25)) * (0.73 + 0.27 * z);
      pixels.push({
        index: (j * TILE + i) * 4,
        col: floor(u),
        dx: u - floor(u),
        dy: v - row,
        start: row * WIDTH,
        next: Math.min(HEIGHT - 1, row + 1) * WIDTH,
        light,
        wire: clamp(1 - abs(parallel - round(parallel)) * 20 * z),
        z,
        rim: clamp((r2 - 0.915) * 15),
        alpha: 255 * clamp((1 - r2) * 24),
      });
    }
  return pixels;
}

let skin: { map: Float32Array; pixels: ReturnType<typeof projection> } | undefined;
export function prepareTerran() {
  return (skin ??= { map: relief(), pixels: projection() });
}

function paintFrame(rgba: Uint8ClampedArray, color: string, frame: number): void {
  const { map, pixels } = prepareTerran();
  const rgb = parseInt(color.slice(1), 16);
  const red = rgb >> 16,
    green = (rgb >> 8) & 255,
    blue = rgb & 255;
  for (const p of pixels) {
    const col = (p.col - frame) & (WIDTH - 1);
    // Bilinear sampling keeps subpixel islands stable as they cross the limb.
    const east = (col + 1) & (WIDTH - 1);
    const top = map[p.start + col]! * (1 - p.dx) + map[p.start + east]! * p.dx;
    const bottom = map[p.next + col]! * (1 - p.dx) + map[p.next + east]! * p.dx;
    const height = top * (1 - p.dy) + bottom * p.dy;
    const coast = clamp(1.2 - abs(height) * 10);
    const land = clamp(height * 13 + 0.5);
    const grid = max(p.wire, clamp(1 - abs(((col + p.dx + 16) % 32) - 16) * 0.88 * p.z));
    const tint = p.light * (land * 0.38 + coast * 0.42) + grid * 0.49 + p.rim * 0.75;
    const shine = coast * p.light * 96 + p.rim * 48;
    const k = p.index;
    rgba[k] = 4 + red * tint + shine;
    rgba[k + 1] = 20 + green * tint + shine;
    rgba[k + 2] = 27 + blue * tint + shine;
    rgba[k + 3] = p.alpha;
  }
}

// Reuse at most 64 small canvases (~1.6 MiB). A paused or remembered world
// keeps its frame and colour. Never allocate a full atlas per player.
const frames = new Map<string, CanvasRenderingContext2D>();
let tile: ImageData | undefined;
export function drawTerran(
  ctx: CanvasRenderingContext2D,
  color: string,
  x: number,
  y: number,
  radius: number,
  ms: number,
  opacity: number,
): boolean {
  const frame = terranFrame(ms);
  const key = color + ':' + frame;
  let surface = frames.get(key);
  if (!surface) {
    if (frames.size >= 64) {
      const oldest = frames.keys().next().value!;
      surface = frames.get(oldest)!;
      frames.delete(oldest);
    } else {
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = TILE;
      surface = canvas.getContext('2d', { willReadFrequently: true }) ?? undefined;
      if (!surface?.createImageData) return false;
      canvas.addEventListener?.('contextrestored', () => frames.clear());
    }
    tile ??= surface.createImageData(TILE, TILE);
    if (!tile?.data) return false;
    paintFrame(tile.data, color, frame);
    surface.putImageData(tile, 0, 0);
    frames.set(key, surface);
  }
  const alpha = ctx.globalAlpha;
  ctx.globalAlpha *= opacity;
  ctx.drawImage(surface.canvas, 0, 0, TILE, TILE, x - radius, y - radius, radius * 2, radius * 2);
  ctx.globalAlpha = alpha;
  return true;
}
