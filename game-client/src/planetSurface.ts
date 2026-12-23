import { SPHERE_PERIOD_MS } from '../../packages/client/src/holoSphere';
import { clamp, TAU } from './regionalBrush';
import { WIDTH, HEIGHT, planetNoise } from './planetTexture';
import { terranRelief } from './terranArt';
import { oceanicSky } from './oceanicArt';
import { lavaPulse, volcanicRelief } from './volcanicArt';
import { barrenRelief } from './barrenArt';

const TILE = 80; // Max diameter of 40 CSS pixels at double density.
const { abs, sin, cos, sqrt, round, max, floor } = Math;

// One column per frame, twice the cadence of the eight repeating wire sectors.
export function planetFrame(ms: number): number {
  return floor((ms * WIDTH) / SPHERE_PERIOD_MS) & (WIDTH - 1);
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
        glint: clamp(-0.56 * x - 0.35 * y + 0.74 * z) ** 14,
        wire: clamp(1 - abs(parallel - round(parallel)) * 20 * z),
        z,
        rim: clamp((r2 - 0.915) * 15),
        alpha: 255 * clamp((1 - r2) * 24),
      });
    }
  return pixels;
}

function prepare() {
  const noise = planetNoise();
  return {
    pixels: projection(),
    terran: terranRelief(noise),
    barren: barrenRelief(noise),
    oceanic: oceanicSky(noise),
    volcanic: volcanicRelief(noise),
  };
}

let surfaces: ReturnType<typeof prepare> | undefined;
export function preparePlanetSurfaces() {
  return (surfaces ??= prepare());
}
export type Surface = 'terran' | 'barren' | 'oceanic' | 'volcanic';
export function hasPlanetSurface(type: string | undefined): type is Surface {
  return type === 'terran' || type === 'barren' || type === 'oceanic' || type === 'volcanic';
}

// Bilinear sampling keeps subpixel islands and fissures stable at the limb.
function sample(
  map: Float32Array,
  p: ReturnType<typeof projection>[number],
  col: number,
  east: number,
) {
  const top = map[p.start + col]! * (1 - p.dx) + map[p.start + east]! * p.dx;
  const bottom = map[p.next + col]! * (1 - p.dx) + map[p.next + east]! * p.dx;
  return top * (1 - p.dy) + bottom * p.dy;
}

function paintFrame(rgba: Uint8ClampedArray, color: string, frame: number, type: Surface): void {
  const atlas = preparePlanetSurfaces();
  const map =
      type === 'oceanic'
        ? atlas.oceanic(frame)
        : type === 'volcanic'
          ? atlas.volcanic.rock
          : atlas[type],
    pixels = atlas.pixels;
  const rgb = parseInt(color.slice(1), 16);
  const red = rgb >> 16,
    green = (rgb >> 8) & 255,
    blue = rgb & 255;
  for (const p of pixels) {
    const col = (p.col - frame) & (WIDTH - 1);
    const east = (col + 1) & (WIDTH - 1);
    const height = sample(map, p, col, east);
    const grid = max(p.wire, clamp(1 - abs(((col + p.dx + 16) % 32) - 16) * 0.88 * p.z));
    let tint = grid * 0.49 + p.rim * 0.75;
    let shine = p.rim * 48;
    const k = p.index;
    if (type === 'volcanic') {
      const { phase, heat, halo } = atlas.volcanic;
      const motion = lavaPulse(phase[p.start + col]!, frame);
      const hot = clamp(sample(heat, p, col, east) * motion * (0.77 + 0.23 * p.z));
      const glow = sample(halo, p, col, east) * motion * (0.81 + 0.19 * p.z);
      const rock = height * p.light;
      // Lava emits its own light. Only the crust is shaded by the terminator.
      rgba[k] = 6 + red * tint + shine + rock * 67 + hot * 280 + glow * 118;
      rgba[k + 1] = 17 + green * tint + shine + rock * 117 + hot * 48 + hot * hot * 114 + glow * 17;
      rgba[k + 2] = 26 + blue * tint + shine + rock * 115 + hot ** 4 * 72 - glow * 8;
      rgba[k + 3] = p.alpha;
      continue;
    }
    if (type === 'oceanic') {
      // Deep water and white cloud cover are independent of the owner grid.
      const cloud = height * p.light;
      const reflection = p.glint * (24 + clamp(height * 8) * 68);
      shine += reflection;
      rgba[k] = 4 + red * tint + shine + cloud * 183;
      rgba[k + 1] = 15 + green * tint + shine + p.light * 19 + cloud * 204;
      rgba[k + 2] = 25 + blue * tint + shine + p.light * 43 + cloud * 192;
      rgba[k + 3] = p.alpha;
      continue;
    }
    if (type === 'barren') {
      // The dry regolith reflects more neutral light than the land on a Terran world.
      const rock = p.light * height;
      tint += rock * 0.77;
      shine += rock * 82;
    } else {
      const coast = clamp(1.2 - abs(height) * 10);
      const land = clamp(height * 13 + 0.5);
      tint += p.light * (land * 0.38 + coast * 0.42);
      shine += coast * p.light * 96;
    }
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
export function drawPlanetSurface(
  ctx: CanvasRenderingContext2D,
  color: string,
  x: number,
  y: number,
  radius: number,
  ms: number,
  opacity: number,
  type: Surface,
): boolean {
  const frame = planetFrame(ms);
  const key = type + color + ':' + frame;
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
    paintFrame(tile.data, color, frame, type);
    surface.putImageData(tile, 0, 0);
    frames.set(key, surface);
  }
  const alpha = ctx.globalAlpha;
  ctx.globalAlpha *= opacity;
  ctx.drawImage(surface.canvas, 0, 0, TILE, TILE, x - radius, y - radius, radius * 2, radius * 2);
  ctx.globalAlpha = alpha;
  return true;
}
