import { describe, expect, it, vi } from 'vitest';
import { patrolPose } from './patrolPose';
import { motionOn } from './graphicsPrefs';

vi.mock('./mapCamera', () => ({ worldDist: (radius: number) => radius }));
vi.mock('./graphicsPrefs', () => ({ motionOn: vi.fn(() => true) }));

describe('patrol orbit', () => {
  const center = { x: 120, y: 80 };
  const at = (ms: number) => patrolPose(center, { x: 0, y: 0 }, 40, ms);

  it('maintains its radius and points along the orbit for a complete turn', () => {
    for (let ms = 0; ms <= 8200; ms += 1025) {
      const pose = at(ms);
      const dx = pose.x - center.x, dy = pose.y - center.y;
      expect(Math.hypot(dx, dy)).toBeCloseTo(26);
      expect(dx * Math.cos(pose.heading) + dy * Math.sin(pose.heading)).toBeCloseTo(0);
      expect(dx * Math.sin(pose.heading) - dy * Math.cos(pose.heading)).toBeGreaterThan(0);
    }
    expect(at(0).x).toBeCloseTo(at(8200).x);
    expect(at(0).x).toBeGreaterThan(at(4100).x);
  });

  it('keeps the selection target at the station with animation disabled', () => {
    vi.mocked(motionOn).mockReturnValueOnce(false);
    expect(at(2050)).toEqual({ ...center, heading: 0 });
  });
});
