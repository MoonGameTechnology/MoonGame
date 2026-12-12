import { describe, expect, it, vi } from 'vitest';
import { patrolPose } from './patrolPose';
import { motionOn } from './graphicsPrefs';

vi.mock('./mapCamera', () => ({ worldDist: (radius: number) => radius }));
vi.mock('./graphicsPrefs', () => ({ motionOn: vi.fn(() => true) }));

describe('patrol figure eight', () => {
  const center = { x: 120, y: 80 };
  const at = (ms: number) => patrolPose(center, { x: 0, y: 0 }, 35, ms);

  it('crosses the station twice, on different headings, and turns into both lobes', () => {
    const start = at(0), cross = at(4100);
    expect(start.x).toBeCloseTo(center.x);
    expect(start.y).toBeCloseTo(center.y);
    expect(cross.x).toBeCloseTo(center.x);
    expect(cross.y).toBeCloseTo(center.y);
    expect(Math.cos(start.heading)).toBeGreaterThan(0);
    expect(Math.cos(cross.heading)).toBeLessThan(0);
    expect(at(2050).x).toBeGreaterThan(center.x);
    expect(at(6150).x).toBeLessThan(center.x);
    expect(at(8200).heading).toBeCloseTo(start.heading);
  });

  it('keeps the selection target at the station with animation disabled', () => {
    vi.mocked(motionOn).mockReturnValueOnce(false);
    expect(at(2050)).toEqual({ ...center, heading: 0 });
  });
});
