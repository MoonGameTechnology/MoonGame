import { visibleState, type VisibleState } from '../../packages/shared-core/src/state/visibility';
import type { MapNode } from './map';
import { boxesOf, placePoly, type ShapeCell, type ShapePlacement, type TerritoryShape } from '../../packages/client/src/territoryGeometry';
import type { GameState } from '../../packages/shared-core/src/state/gameState';
import { crossingT, laneRoad, subPolyline } from '../../packages/shared-core/src/state/roads';

type Point = { x: number; y: number };
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const ease = (x: number) => { const t = clamp(x); return t * t * (3 - 2 * t); };

export class Discoveries {
  private starts = new Map<string, number>();

  observe(before: GameState, next: GameState, now: number, reset: boolean): void {
    if (reset || !next.match.darkFog || next.match.status === 'ended') {
      this.starts.clear();
      return;
    }
    for (const p of Object.values(next.planets)) {
      if (!p.chartCell || before.planets[p.id]?.chartCell) continue;
      this.starts.set(p.id, now);
      if (this.starts.size > 8) this.starts.delete(this.starts.keys().next().value!);
    }
  }

  draw(g: CanvasRenderingContext2D, state: GameState, project: (p: Point) => Point, now: number): void {
    for (const [id, start] of this.starts) {
      const t = (now - start) / 1000;
      const p = state.planets[id];
      if (!p?.chartCell || t >= 2.45) {
        this.starts.delete(id);
        continue;
      }
      const rim = p.chartCell.poly.map(([x, y]) => project({ x, y }));
      if (rim.length < 3) continue;
      const fade = 1 - ease((t - 1.65) / .77);
      g.save();
      g.lineJoin = 'round';
      g.lineCap = 'round';
      g.strokeStyle = '#ffc263';
      g.fillStyle = '#ffdb91';
      const path = (pts: Point[]) => {
        g.beginPath();
        for (const a of pts) g.lineTo(a.x, a.y);
      };
      const trace = (pts: Point[], head: number, alpha: number) => {
        if (head <= 0 || !pts.length) return;
        const segment = subPolyline(pts, 0, head);
        path(segment);
        g.globalAlpha = .68 * fade * alpha;
        g.lineWidth = 1.45;
        g.stroke();
        const tip = segment.at(-1)!;
        g.globalAlpha = fade * alpha * (1 - ease((head - .8) * 5));
        path(subPolyline(pts, Math.max(0, head - .23), head));
        g.lineWidth = 3;
        g.stroke();
        g.beginPath();
        g.arc(tip.x, tip.y, 2.4, 0, Math.PI * 2);
        g.fill();
      };
      // The first half rides the real forked trails to the crossings. Then both
      // fronts run around the rim, and the light continues to the adjacent markers.
      for (const [i, dest] of (p.links ?? []).entries()) {
        const road = laneRoad(state, id, dest);
        if (!road) continue;
        const k = crossingT(state, id, dest);
        trace(road.map(project), k * ease(t / .56) + (1-k) * ease((t - 1.2 - i * .06) / .67), 1);
      }
      const reach = ease((t - .54) / .79);
      if (reach > 0) {
        const charge = ease((t - .55) / .72) * (1 - ease((t - 1.5) / .56));
        path(rim);
        g.closePath();
        g.globalAlpha = .14 * charge;
        g.fill();
        g.shadowColor = '#ffc263';
        g.shadowBlur = 7;
        for (let i = 0; i < rim.length; i++) {
          const a = rim[i]!, b = rim[(i+1) % rim.length]!;
          const mid = { x: (a.x+b.x)/2, y: (a.y+b.y)/2 };
          trace([mid,a], reach, .85);
          trace([mid,b], reach, .85);
          g.globalAlpha = charge;
          g.save();
          g.translate(a.x,a.y);
          g.rotate(Math.PI/4);
          g.fillRect(-1.7,-1.7,3.4,3.4);
          g.restore();
        }
      }
      g.restore();
    }
  }
}

// The network roster is replaced on a chart expansion. Use a shape per roster so
// zoom or ownership changes still reuse terrain and classified border caches.
const chartShapes = new WeakMap<readonly MapNode[], TerritoryShape>();
export function chartShape(state: GameState, roster: readonly MapNode[]): TerritoryShape {
  const cached = chartShapes.get(roster);
  if (cached) return cached;
  const indices = new Map(roster.map((n,i) => [n.id, i]));
  const cells = roster.flatMap(({ id }, idx) => {
    const chart = state.planets[id]?.chartCell;
    if (!chart) return [];
    return [{ idx, poly: chart.poly, tags: chart.peers.map(k => k ? indices.get(k) ?? -1 : -1) }];
  });
  const result = { cells, boxes: boxesOf(cells) };
  chartShapes.set(roster, result);
  return result;
}

export function drawFrontier(g: CanvasRenderingContext2D, cells: readonly ShapeCell[], place: ShapePlacement): void {
  g.save();
  g.strokeStyle = 'rgba(116,197,225,0.44)';
  g.lineWidth = 1;
  g.beginPath();
  for (const cell of cells) {
    const poly = placePoly(cell.poly, place);
    for (let i=0; i<poly.length; i++) {
      if (cell.tags[i] !== -1) continue;
      g.moveTo(...poly[i]!);
      g.lineTo(...poly[(i+1) % poly.length]!);
    }
  }
  g.stroke();
  g.restore();
}

export function chartChanged(old: GameState, fresh: GameState): boolean {
  if (old.match.status !== fresh.match.status || old.topology !== fresh.topology) return true;
  if (Object.keys(old.planets).length !== Object.keys(fresh.planets).length) return true;
  return Object.values(fresh.planets).some(p => {
    const before = old.planets[p.id];
    return !before || !!p.chartCell !== !!before.chartCell || p.links?.length !== before.links?.length;
  });
}

/** Only the local player's chart reaches the UI. Commands, worker startup, bots
 * and saves still need the complete world. A network snapshot or another match
 * has a different identity and cannot inherit an old chart's source. */
export class SoloChart {
  private readonly sources = new WeakMap<GameState, GameState>();

  project(state: GameState, viewer: string, data: Parameters<typeof visibleState>[2]): GameState {
    if (!state.match.darkFog) return state;
    const view = visibleState(state, viewer, data);
    this.sources.set(view, state);
    return view;
  }

  source(view: GameState): GameState {
    return this.sources.get(view) ?? view;
  }

  contacts(view: GameState) {
    return this.sources.has(view) ? (view as VisibleState).signatures : undefined;
  }
}
