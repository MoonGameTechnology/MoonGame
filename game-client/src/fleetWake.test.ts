import { expect, it } from 'vitest';
import type { Fleet, GameState } from '../../packages/shared-core/src/index';
import { beginWakeFrame, clearWakes, noteRetreat, retreatAge, wakePath } from './fleetWake';

it('поворачивает за флотом вдоль уже пройденных участков, сохраняя сдвиг корпуса и размер в пикселях', () => {
  const road = [{ x: 0, y: 0 }, { x: 15, y: 0 }, { x: 15, y: 15 }];
  const point = wakePath({ x: 120, y: 90, ang: Math.PI / 2 }, road, 2 / 3, 2);
  expect(point(0)).toEqual({ x: 120, y: 90 });
  expect(point(8)).toEqual({ x: 120, y: 82 });
  expect(point(10)).toEqual({ x: 120, y: 80 });
  expect(point(18)).toEqual({ x: 112, y: 80 });
  expect(point(18, 2)).toEqual({ x: 112, y: 78 });
});

it('при старте и совпадающих точках след остаётся строго за двигателем', () => {
  const origin = { x: 24, y: 14, ang: 0 };
  const path = wakePath(origin, [origin, origin], 0, 3);
  expect(path(8)).toEqual({ x: 16, y: 14 });
});

it('вспышка только у выжившего своего флота на начальном отрезке подтверждённого отхода', () => {
  const f = { id: 'a', owner: 'me', retreatHasteUntil: 900, movement: { from: 'p', to: 'q', departedAt: 50 } } as Fleet;
  const s = { fleets: { a: f }, time: 50 } as unknown as GameState;
  const escape = (owner = 'me', escaped = true) => noteRetreat(s, 'me', {
    type: 'fleet.retreated', payload: { fleetId: 'a', owner, escaped },
  }, 100);
  expect(retreatAge(f, 140)).toBeUndefined();
  escape('them');
  escape('me', false);
  expect(retreatAge(f, 140)).toBeUndefined();
  escape();
  expect(retreatAge(f, 140)).toBe(40);
  f.movement!.to = 'next';
  expect(retreatAge(f, 150)).toBeUndefined();
  escape();
  clearWakes();
  expect(retreatAge(f, 150)).toBeUndefined();
  escape();
  beginWakeFrame(2800);
  expect(retreatAge(f, 2800)).toBeUndefined();
  f.battleId = 'new';
  escape();
  expect(retreatAge(f, 150)).toBeUndefined();
});
