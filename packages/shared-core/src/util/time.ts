/** Milliseconds in one hour — the base unit for all real-time durations. */
export const MS_PER_HOUR = 3_600_000;
/** Milliseconds in one day — used for daily-rate computations (upkeep). */
export const MS_PER_DAY = 86_400_000;

/** Round the deadline once. At ×3600, adding 17 ms every game minute
 * would delay the sixtieth scan until after the end of the game hour. */
export function nextGameMinute(after: number, hour: number): number {
  const minute = Math.floor(after * 60 / hour) + 1;
  return Math.max(Math.floor(after) + 1, Math.ceil(minute * hour / 60));
}
