import { maxScaleForBounds, type Viewport } from '../../packages/client/src/camera';
import type { MapNode } from './map';
import { cam, insets, mapBounds, world } from './mapCamera';

interface Point { x: number; y: number }

function smooth(value: number): number {
  const t = Math.max(0, Math.min(1, value));
  return t * t * (3 - 2 * t);
}

/** A whole-map view is silent. The closest visible hole supplies a single loop,
 * strongest at full zoom in the centre of the playable area, silent at its edges. */
export function blackHoleFocus(
  holes: readonly Point[], project: (p: Point) => Point, view: Viewport,
  zoom: number, maxZoom: number,
): number {
  if (!holes.length || zoom <= 1 || maxZoom <= 1) return 0;
  const halfWidth = (view.right - view.left) / 2;
  const halfHeight = (view.bottom - view.top) / 2;
  if (halfWidth <= 0 || halfHeight <= 0) return 0;
  const x = view.left + halfWidth;
  const y = view.top + halfHeight;
  let nearest = 1;
  for (const hole of holes) {
    const p = project(hole);
    nearest = Math.min(nearest, Math.hypot((p.x - x) / halfWidth, (p.y - y) / halfHeight));
  }
  return smooth(Math.log(zoom) / Math.log(maxZoom)) * smooth(1 - nearest);
}

/** Ease across discrete camera jumps too. Snap the very end so an inaudible loop pauses. */
export function fadeBlackHole(current: number, target: number, elapsedMs: number): number {
  const next = target + (current - target) * Math.exp(-Math.min(elapsedMs, 100) / 140);
  return Math.abs(next - target) < 0.001 ? target : next;
}

export function trackBlackHoleSound(setFocus: (level: number) => void) {
  let map: readonly MapNode[] | undefined;
  let holes: readonly MapNode[] = [];
  let level = 0;
  return (nodes: readonly MapNode[], active: boolean, dt: number): void => {
    if (map !== nodes) {
      // Celestial bodies are public geometry, drawn even through fog.
      holes = nodes.filter(n => n.sector === 'black_hole');
      map = nodes;
    }
    if (active && holes.length) {
      const focus = blackHoleFocus(holes, world, insets(), cam.scale, maxScaleForBounds(mapBounds()));
      level = fadeBlackHole(level, focus, dt);
    } else {
      level = 0;
    }
    setFocus(level);
  };
}
