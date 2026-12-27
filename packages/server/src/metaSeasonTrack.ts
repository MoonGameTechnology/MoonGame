/**
 * The season track's view and its medal (owner, 2026-11-26): a reward on every level of
 * both tracks, the season medal III / II / I, supply crates past the last level. Split out
 * of `metaEconomy.ts` (SLIM-1); the grants themselves stay with the economy's transaction.
 */
import type { MetaEconomyAccount, MetaSeasonState, MetaSeasonView } from '@void/protocol';
import type { MetaEconomyCatalog, MetaSeasonDefinition } from './metaEconomyCatalog';
import { metaEconomyFingerprint } from './metaEconomyIdentity';
import type { MetaEconomyTransaction } from './metaEconomyStore';

const DAY = 24 * 60 * 60 * 1000;

const safeAdd = (a: number, b: number): number => {
  const sum = a + b;
  if (!Number.isSafeInteger(sum)) throw new Error('E_META_OVERFLOW');
  return sum;
};

/** The level reached: XP over the per-level step, the first level at zero XP. */
export function seasonLevel(season: MetaSeasonDefinition, progress?: MetaSeasonState): number {
  return progress ? Math.min(season.levels, 1 + Math.floor(progress.xp / season.xpPerLevel)) : 0;
}

/** What `GET /meta-economy/me` shows of one season for this account. */
export function seasonView(
  season: MetaSeasonDefinition,
  account: MetaEconomyAccount,
  now: number,
): MetaSeasonView {
  const progress = account.season[season.id];
  const endsAt = season.startsAt + season.durationDays * DAY;
  return {
    id: season.id,
    nameKey: season.nameKey,
    startsAt: season.startsAt,
    endsAt,
    levels: season.levels,
    xpPerLevel: season.xpPerLevel,
    ...(season.dailyXp ? { dailyXp: season.dailyXp } : {}),
    xp: progress?.xp ?? 0,
    level: seasonLevel(season, progress),
    premium: progress?.premium ?? false,
    active: account.activeSeasonId === season.id,
    started: progress !== undefined,
    archived: now >= endsAt,
    contracts: season.contracts.map((contract) => ({
      id: contract.id,
      metric: contract.metric,
      target: contract.target,
      progress: progress?.contracts[contract.id] ?? 0,
      xp: contract.xp,
      available: now >= season.startsAt + (contract.week - 1) * 7 * DAY,
      completed: progress?.claimed.includes(`contract:${contract.id}`) ?? false,
    })),
    milestones: season.milestones.map((milestone) => ({
      level: milestone.level,
      free: milestone.free.labelKey,
      premium: milestone.premium.labelKey,
      freeClaimed: progress?.claimed.includes(`free:${milestone.level}`) ?? false,
      premiumClaimed: progress?.claimed.includes(`premium:${milestone.level}`) ?? false,
      choices: milestone.free.choices ?? [],
      ...(milestone.free.module ? { module: milestone.free.module } : {}),
      freeReward: structuredClone(milestone.free),
      premiumReward: structuredClone(milestone.premium),
    })),
    ...(season.overflow
      ? {
          overflow: {
            xp: season.overflow.xp,
            reward: structuredClone(season.overflow.reward),
            crates: Math.floor((progress?.overflowXp ?? 0) / season.overflow.xp),
            progress: (progress?.overflowXp ?? 0) % season.overflow.xp,
          },
        }
      : {}),
  };
}

/** The season medal: III mid-track, II at the end, I at the end with the pass. It pays like
 *  a profile medal of that degree — Sovereigns and Warrants here, once per account through
 *  its own counter (profile medals are a closed list) — and stays as an entitlement. */
export async function grantSeasonMedal(
  tx: MetaEconomyTransaction,
  accountId: string,
  account: MetaEconomyAccount,
  medals: MetaEconomyCatalog['medals'],
  seasonId: string,
  grade: 1 | 2 | 3,
  at: number,
): Promise<void> {
  const counter = `medal:season_${seasonId}:${grade}`;
  if (account.counters[counter]) return;
  account.counters[counter] = 1;
  const pay = medals.grades[grade];
  account.sovereigns = safeAdd(account.sovereigns ?? 0, pay.sovereigns);
  if (pay.warrants > 0) await tx.creditWarrants(accountId, pay.warrants, 'medal_reward', counter, at);
  const key = metaEconomyFingerprint([accountId, counter]);
  await tx.saveReceipt('value:medal:' + key, key, { counter, ...pay });
  const look = `medal:${seasonId}:${grade}`;
  if (!account.cosmetics.includes(look)) account.cosmetics.push(look);
}
