import { motionOn } from './graphicsPrefs';
import { worldDist } from './mapCamera';

type Point = { x: number; y: number };

/** A cosmetic racetrack inside the patrol circle, in screen pixels. Shared with picking. */
export function patrolPose(center: Point, station: Point, radius: number, now: number) {
  const size = Math.min(42, worldDist(radius) * 0.65);
  if (!motionOn() || size < 4) return { ...center, heading: 0 };
  const bend = 0.36;
  const half = 1 - bend;
  const straight = 2 * half;
  const arc = Math.PI * bend;
  const lap = 2 * (straight + arc);
  const phase = now / 8200 + station.x * 0.007 + station.y * 0.011;
  const s = (phase - Math.floor(phase)) * lap;
  let x: number;
  let y: number;
  let heading: number;
  if (s < straight) {
    x = s - half;
    y = -bend;
    heading = 0;
  } else if (s < straight + arc) {
    heading = (s - straight) / bend;
    x = half + bend * Math.sin(heading);
    y = -bend * Math.cos(heading);
  } else if (s < 2 * straight + arc) {
    x = half - (s - straight - arc);
    y = bend;
    heading = Math.PI;
  } else {
    heading = Math.PI + (s - 2 * straight - arc) / bend;
    x = -half + bend * Math.sin(heading);
    y = -bend * Math.cos(heading);
  }
  return { x: center.x + x * size, y: center.y + y * size, heading };
}
