import type { MatchClock } from './store/types';

export function validPreparationMinutes(minutes: unknown): minutes is number {
  return typeof minutes === 'number' && Number.isSafeInteger(minutes) && minutes >= 0 &&
    Number.isSafeInteger(Date.now() + minutes * 60_000);
}

/** Seed a single real-time deadline. Subsequent loads use the stored clock verbatim. */
export function preparationClock(minutes: number | undefined, gameTime: number, timeScale: number, wallTime = Date.now()): MatchClock | undefined {
  if (!minutes) return undefined;
  return { wallTime, gameTime, timeScale, running: false, startsAt: wallTime + minutes * 60_000 };
}

export function validatedClockTransitions(anchor: MatchClock | undefined) {
  if (
    anchor &&
    (!Number.isFinite(anchor.wallTime) ||
      !Number.isFinite(anchor.gameTime) ||
      anchor.gameTime < 0 ||
      !Number.isFinite(anchor.timeScale) ||
      anchor.timeScale <= 0 ||
      typeof anchor.running !== 'boolean' ||
      (anchor.startsAt !== undefined && (!Number.isSafeInteger(anchor.startsAt) || anchor.running)))
  )
    throw new Error('E_CLOCK_SNAPSHOT');
  const transitions = anchor?.coalitionTransitions ?? [];
  if (
    !Array.isArray(transitions) ||
    transitions.some(
      (segment, index) =>
        !segment ||
        !Number.isFinite(segment.wallTime) ||
        !Number.isFinite(segment.gameTime) ||
        segment.gameTime < 0 ||
        !Number.isFinite(segment.timeScale) ||
        segment.timeScale <= 0 ||
        segment.gameTime > anchor!.gameTime ||
        (index > 0 && segment.gameTime < transitions[index - 1]!.gameTime),
    )
  )
    throw new Error('E_CLOCK_SNAPSHOT');
  return transitions;
}
