import { motionOn } from './graphicsPrefs';
import { worldDist } from './mapCamera';

type Point = { x: number; y: number };

/** A figure eight around the station. Rendering and picking share the same screen pose. */
export function patrolPose(center: Point, station: Point, radius: number, now: number) {
  const width = Math.min(42, worldDist(radius) * 0.65);
  if (!motionOn() || width < 4) return { ...center, heading: 0 };
  const height = width * (26 / 57);
  const phase = now / 8200 + station.x * 0.007 + station.y * 0.011;
  const angle = 2 * Math.PI * phase;
  return {
    x: center.x + width * Math.sin(angle),
    y: center.y + height * Math.sin(2 * angle),
    heading: Math.atan2(2 * height * Math.cos(2 * angle), width * Math.cos(angle)),
  };
}
