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

/** Map symbols also work with the visual clock stopped. */
export function drawAnomaly(g: CanvasRenderingContext2D, kind: string, c: Point, radius: number, time: number): void {
  const turn = time * .00028;
  const tau = Math.PI * 2;
  g.save();
  g.translate(c.x, c.y);
  g.scale(radius / 16, radius / 16);
  g.lineWidth = 1.25;
  if (kind === 'crystal_field') {
    for (let i = 0; i < 5; i++) {
      g.save();
      g.rotate(i * tau / 5 + turn * .35);
      g.translate(0, -8 - Math.sin(turn + i) * 2);
      g.beginPath();
      g.moveTo(0,-11); g.lineTo(4,-2); g.lineTo(0,6); g.lineTo(-4,-2); g.closePath();
      g.fillStyle = '#173654';
      g.strokeStyle = '#7ce9ff';
      g.fill(); g.stroke();
      g.beginPath(); g.moveTo(0,-11); g.lineTo(0,6); g.lineTo(-4,-2);
      g.fillStyle = i % 2 ? '#a688ff' : '#41b6db';
      g.fill();
      g.restore();
    }
  } else if (kind === 'blind_veil') {
    const mist = g.createRadialGradient(0,0,1,0,0,38);
    mist.addColorStop(0, '#9b7dfa55'); mist.addColorStop(1, '#48358300');
    g.fillStyle = mist; g.fillRect(-38,-38,76,76);
    g.rotate(-.43);
    for (let i=0; i<7; i++) {
      const y = (i-3)*3, w = 22 - Math.abs(y);
      const tide = 10 * Math.sin(turn*2 + i*.4);
      g.strokeStyle = i % 2 ? '#e6ccffbf' : '#b090ffa6';
      g.beginPath(); g.moveTo(-w,y);
      g.bezierCurveTo(-w*.26,y-11+tide,w*.27,y+11-tide,w,y); g.stroke();
    }
  } else if (kind === 'gravity_lens') {
    g.rotate(-.6);
    for (let i=0; i<4; i++) {
      const a = Math.PI*i + (i > 1 ? -turn : turn);
      g.strokeStyle = i > 1 ? '#75bfffad' : '#b6f7ff';
      g.beginPath(); g.ellipse(0,0,13+i*2,10+i,0,a,a+2.35); g.stroke();
    }
    g.fillStyle = '#eefcff'; g.fillRect(-1,-5,2,10); g.fillRect(-5,-1,10,2);
  } else if (kind === 'infected_system') {
    g.strokeStyle = '#a0eb5c';
    g.fillStyle = '#c9ff80';
    for (let i=0; i<7; i++) {
      g.rotate(tau/7);
      const r = 19 + 2 * Math.sin(turn*3 + i);
      g.beginPath(); g.moveTo(0,9); g.lineTo(3,14); g.lineTo(1,r); g.stroke();
      g.fillRect(-.5,r-1,3,3);
    }
  }
  g.restore();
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
