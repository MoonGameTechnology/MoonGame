import type { Fleet, UnitStack } from '../../packages/shared-core/src/index';
import type { Pool } from './fleetSummary';

interface Sample {
  fleet: Fleet;
  shield: Pool;
  time: number;
  now: number;
  phase: 'unknown' | 'waiting' | 'charging';
  start?: number;
}

// A fresh contact may already be charging. Compare only uninterrupted readings
// from identified fleets on screen. Keep neither coordinates nor a global timer.
let previous = new Map<string, Sample>();
let current = new Map<string, Sample>();

export function clearShieldFrames(): void {
  previous.clear();
  current.clear();
}

export function beginShieldFrame(): void {
  const recycled = previous;
  previous = current;
  current = recycled;
  current.clear();
}

function sameStacks(a: UnitStack[] | undefined, b: UnitStack[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  return a.every((st, i) => st.unit === b[i]?.unit && st.count === b[i]?.count);
}

/** The first real increase after depletion or a visible pause. Never integrate
 * the regeneration rate on the client or re-arm on every incremental tick. */
export function shieldRecoveryAge(
  f: Fleet,
  shield: Pool,
  time: number,
  now: number,
): number | undefined {
  const old = previous.get(f.id);
  if (
    !old ||
    old.fleet.owner !== f.owner ||
    now - old.now > 500 ||
    time < old.time ||
    old.shield.max !== shield.max ||
    !sameStacks(old.fleet.units, f.units) ||
    !sameStacks(old.fleet.landing, f.landing)
  ) {
    current.set(f.id, {
      fleet: f,
      shield,
      time,
      now,
      phase: shield.cur === 0 || f.battleId ? 'waiting' : 'unknown',
    });
    return;
  }
  if (f.battleId || shield.cur < old.shield.cur || f.lastDamagedAt !== old.fleet.lastDamagedAt) {
    old.phase = 'waiting';
    old.start = undefined;
  } else if (shield.cur > old.shield.cur) {
    if (time > old.time && old.phase === 'waiting') old.start = now;
    old.phase = 'charging';
  } else if (time > old.time && old.phase === 'unknown') {
    old.phase = 'waiting';
  }
  old.shield = shield;
  old.time = time;
  old.now = now;
  old.fleet = f;
  current.set(f.id, old);
  if (old.start !== undefined && now - old.start < 2350) return (now - old.start) / 1000;
  return undefined;
}
