import { describe, expect, it, vi } from 'vitest';
import { strokeAttackPath } from './attackPath';

const state = vi.hoisted(() => ({ motion: true }));
vi.mock('./graphicsPrefs', () => ({ motionOn: () => state.motion, fxBreath: () => 0.77 }));
vi.mock('./mapPalette', () => ({ HOSTILE: '#ff5a4d' }));

describe('маршрут атаки', () => {
  it('волна идёт по длине пути и переходит через поворот, а без движения остаётся пунктир', () => {
    const gradient = vi.fn(() => ({ addColorStop: vi.fn() }));
    const offsets: number[] = [];
    const g = {
      save: vi.fn(), restore: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
      createLinearGradient: gradient, lineDashOffset: 0, setLineDash: vi.fn(),
      stroke() { offsets.push(g.lineDashOffset); },
    };
    const render = () => strokeAttackPath(g as unknown as CanvasRenderingContext2D,
      [{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 50 }], 1250);
    render();
    expect(gradient).toHaveBeenNthCalledWith(1, 32, 0, 68, 0);
    expect(gradient).toHaveBeenNthCalledWith(2, 50, -18, 50, 18);
    expect(offsets[0]).toBeLessThan(0);
    expect(offsets[2]! - offsets[1]!).toBe(50);
    state.motion = false;
    offsets.length = 0;
    render();
    expect(g.setLineDash).toHaveBeenLastCalledWith([6, 5]);
    expect(offsets).toEqual([0]);
    expect(gradient).toHaveBeenCalledTimes(2);
  });
});
