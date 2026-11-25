import type { ProfileMetric, ProfileProgress } from '@void/protocol';
import { Rng, seedRng } from '@void/shared-core';

/** The opening record is an immutable simulation. Keep its reward scale fixed so a
 * balance change for future matches cannot retroactively change a public profile. */
export function botStartingCareer(seed: number) {
  const rng = new Rng(seedRng(`bot-career-v1:${seed}`));
  const matches = 1 + Math.floor(240 * rng.nextFloat() ** 2);
  const winChance = 0.12 + 0.38 * rng.nextFloat();
  const progress = { matches, wins: 0, worlds: 0, buildings: 0, explored: 0, defended: 0 };
  let xp = 0;
  for (let i = 0; i < matches; i++) {
    const won = rng.chance(winChance);
    const worlds = won ? rng.nextInt(2, 8) : rng.nextInt(0, 4);
    const buildings = worlds * rng.nextInt(1, 6);
    const explored = worlds + rng.nextInt(1, 9);
    const score = worlds * 60 + buildings * 12;
    progress.wins += Number(won);
    progress.worlds += worlds;
    progress.buildings += buildings;
    progress.explored += explored;
    if (won) progress.defended += worlds;
    // Original match scale: participation, capped score bonus, victory bonus.
    xp += 40 + Math.min(100, Math.floor(score / 10)) + (won ? 160 : 0);
  }
  return { xp, progress };
}

/** Real counters are credited once by settlement and never mutated by profile reads. */
export function botProfileTotals(seed: number, earnedXp: number, earned: ProfileProgress) {
  const opening = botStartingCareer(seed);
  const progress: ProfileProgress = { ...opening.progress };
  for (const [key, value] of Object.entries(earned)) {
    const metric = key as ProfileMetric;
    progress[metric] = Math.min(Number.MAX_SAFE_INTEGER, (progress[metric] ?? 0) + value);
  }
  return {
    startingMatches: opening.progress.matches,
    xp: Math.min(Number.MAX_SAFE_INTEGER, opening.xp + earnedXp),
    progress,
    statistics: { matches: progress.matches!, wins: progress.wins! },
  };
}
