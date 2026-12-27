import {
  PRACTICE_LESSONS,
  isAcademyAct,
  type GalacticLesson,
  earnedMedalGrades,
  type MedalRewardGrant,
} from '@void/protocol';
import { tutorialShare, medalReward } from './trainingReward';
import type { MetaEconomy } from './metaEconomy';
import type { MetaEconomyCatalog } from './metaEconomyCatalog';
import type { ProfileStore } from './profileStore';
import type { CommanderStore, CorpStore, UserStore } from './store';

export interface MedalRewardDeps {
  profiles: Pick<ProfileStore, 'progress'>;
  commanders: Pick<CommanderStore, 'creditMatch' | 'hasCredit'>;
  economy: Pick<MetaEconomy, 'unpaidMedals' | 'claimMedals' | 'claimTrainingLesson'>;
  table: MetaEconomyCatalog['medals'];
  news?: { users: Pick<UserStore, 'findById'>; corps: Pick<CorpStore, 'membershipOf' | 'getCorp'> };
}

async function creditLessonXp(deps: MedalRewardDeps, accountId: string, lesson: GalacticLesson) {
  const { xp } = tutorialShare(deps.table, lesson);
  if (xp)
    await deps.commanders.creditMatch(`training-xp:${accountId}:${lesson}`, [{ accountId, xp }]);
}

/**
 * Pays every profile medal degree the account has reached and not been paid for: Sovereigns,
 * Warrants and commander XP according to the economy catalog. The tutorial shares one
 * budget with its individual lessons. Degrees reached before rewards existed are
 * paid on the first call too.
 *
 * Two stores hold the value, so the order makes a retry safe: XP first, per degree, under
 * its own idempotency key; then the economy marks the degrees paid and credits the
 * currencies in one transaction. A failure between them leaves the degrees unpaid, and
 * the retry's XP credits are no-ops.
 */
export async function settleMedalRewards(
  deps: MedalRewardDeps,
  accountId: string,
  lesson?: GalacticLesson,
): Promise<MedalRewardGrant[]> {
  if (lesson) {
    // A durable, idempotent lesson payment is the source for XP and progress.
    const result = await deps.economy.claimTrainingLesson(accountId, lesson);
    if (!result.ok) throw new Error(result.code);
    if (isAcademyAct(lesson) || !(await deps.commanders.hasCredit(`medal-xp:${accountId}:tutorial:3`)))
      await creditLessonXp(deps, accountId, lesson);
    return [];
  }
  const earned = earnedMedalGrades(await deps.profiles.progress(accountId));
  const unpaid = await deps.economy.unpaidMedals(accountId, earned);
  if (unpaid.length === 0) return [];
  // Resolve server-owned identity before any reward writes. A failed lookup leaves the
  // degrees unpaid, so the next request retries without losing or duplicating the news.
  const user = deps.news ? await deps.news.users.findById(accountId) : null;
  const membership = user && deps.news ? await deps.news.corps.membershipOf(accountId) : null;
  const corporation =
    membership && membership.role !== 'recruit' && deps.news
      ? await deps.news.corps.getCorp(membership.corpId)
      : null;
  const news = user
    ? {
        login: user.login,
        corp: corporation ? { id: corporation.corpId, name: corporation.name } : null,
      }
    : undefined;
  for (const ref of unpaid) {
    if (ref.medalId === 'tutorial') {
      if (!(await deps.commanders.hasCredit(`medal-xp:${accountId}:tutorial:3`)))
        for (const lesson of PRACTICE_LESSONS) await creditLessonXp(deps, accountId, lesson);
      continue;
    }
    const { xp } = medalReward(deps.table, ref);
    if (xp > 0)
      await deps.commanders.creditMatch(`medal-xp:${accountId}:${ref.medalId}:${ref.grade}`, [
        { accountId, xp },
      ]);
  }
  const result = await deps.economy.claimMedals(accountId, unpaid, news);
  if (!result.ok) throw new Error(result.code);
  return result.receipt.medals ?? [];
}
