import { settleCorpMaterials } from './corpMatchMaterials';
import type { MetaEconomyCatalog } from './metaEconomyCatalog';
import { deliverMail } from './accountMail';
import { grantCollectionReward } from './commanderCollection';
import { eligibleHeroCardTickets, galacticHeroGrade, galacticHeroIds, heroCardRollChance } from '@void/shared-core';
import grades from '../../../data/heroGrades.json';
import { createHash } from 'node:crypto';
import type { MatchCollectionReward, MetaCommandReceipt, MetaEconomyAccount } from '@void/protocol';
import type { MetaEconomyTransaction } from './metaEconomyStore';
import type { MatchRewardFacts } from './metaEconomy';
import type { FinalRewardFacts } from './matchRewardFacts';

const safeAdd = (a: number, b: number): number => {
  const result = a + b;
  if (!Number.isSafeInteger(result) || result > 1_000_000_000) throw new Error('E_META_LIMIT');
  return result;
};
/** Seed is secret until the final facts commit, independent of match/account IDs. */
function rng(seed: string): () => number {
  let index = 0;
  return () =>
    createHash('sha256').update(`${seed}:${index++}`).digest().readUInt32BE(0) / 0x1_0000_0000;
}

/** Pursuit keeps its original independent seed and always wins a collision. */
function grantSkillCard(account: MetaEconomyAccount, grant: MatchCollectionReward, reward: FinalRewardFacts): void {
  if ((account.pursuitRank ?? 0) < 4 && rng(reward.seed + ':pursuit')() < heroCardRollChance) {
    account.pursuitRank = (account.pursuitRank ?? 0) + 1;
    grant.pursuitRank = account.pursuitRank;
    return;
  }
  const version = reward.policy.heroSkillCards;
  if (!version) return;
  const draw = rng(reward.seed + ':hero-skill-cards-v1');
  if (draw() >= heroCardRollChance) return;
  const tickets = eligibleHeroCardTickets(version, account.skillRanks);
  if (!tickets.length) return;
  const id = tickets[Math.floor(draw() * tickets.length)]!;
  const rank = (account.skillRanks?.[id] ?? 0) + 1;
  (account.skillRanks ??= {})[id] = rank;
  grant.skillCard = { id, rank };
}

/** Runs inside MetaEconomy's inventory/wallet/material/receipt transaction. */
export async function settleFinalMatch(
  tx: MetaEconomyTransaction,
  account: MetaEconomyAccount,
  receipt: MetaCommandReceipt,
  facts: MatchRewardFacts,
  reward: FinalRewardFacts,
  catalog: MetaEconomyCatalog,
): Promise<{ materials: Record<string, number>; personal: Record<string, number>; eligible: boolean }> {
  const { policy } = reward;
  const eligible = reward.reason === 'active' || reward.reason === 'eliminated';
  // Integer basis points give exact positive half-up rounding at every boundary.
  const rounded = (base: number) => Math.floor((base * reward.formatFactor! + 5000) / 10000);
  const baseWarrants = eligible ? (reward.formatFactor ? 10 * rounded(5) : policy.baseWarrants) : 0;
  const baseMaterials = eligible ? (reward.formatFactor ? rounded(3) : policy.baseMaterialCount) : 0;
  const killWarrants = eligible ? Math.floor(reward.kills / policy.killsPerWarrant) : 0;
  const sovereigns = eligible
    ? Math.min(policy.maxSovereigns, Math.floor(reward.score / policy.scoreDivisor))
    : 0;
  const veteranMaterials = eligible
    ? Math.min(
        policy.veteranMaterialCap,
        Math.floor(reward.veteranPoints / policy.veteranPointsPerMaterial),
      )
    : 0;
  const materials: Record<string, number> = {};
  const roll = rng(reward.seed);
  const totalWeight = policy.materialPool.reduce((sum, entry) => sum + entry.weight, 0);
  for (let i = 0; i < baseMaterials + veteranMaterials; i++) {
    let value = roll() * totalWeight;
    const id = policy.materialPool.find((entry) => (value -= entry.weight) < 0)!.materialId;
    materials[id] = (materials[id] ?? 0) + 1;
  }
  receipt.matchReward = {
    version: policy.version,
    reason: reward.reason,
    score: reward.score,
    scoreDivisor: policy.scoreDivisor,
    maxSovereigns: policy.maxSovereigns,
    kills: reward.kills,
    killsPerWarrant: policy.killsPerWarrant,
    baseWarrants,
    killWarrants,
    baseMaterials,
    veteranPoints: reward.veteranPoints,
    veteranMaterials,
    moduleChance: policy.moduleChance,
  };
  if (eligible && policy.commanderCollection) {
    const draw = rng(reward.seed + ':collection');
    const fullCopy = draw() < 0.05;
    const shards = (reward.formatFactor ?? 10000) >= 15000 ? 40 : (reward.formatFactor ?? 10000) >= 12000 ? 30 : 20;
    receipt.matchReward.collectionReward = grantCollectionReward(account, draw(), fullCopy ? 0 : shards, Number(fullCopy));
    grantSkillCard(account, receipt.matchReward.collectionReward, reward);
  } else if (eligible && reward.heroTokenCount) {
    const candidates = galacticHeroIds.filter(id => {
      const grade = galacticHeroGrade(id) as keyof typeof grades;
      const cap = grades[grade].skillSlots;
      const { stars, tokens } = account.heroProgress?.[id] ?? { stars: 1, tokens: 0 };
      let needed = 0;
      for (let star = stars; star < cap; star++) needed += star * 10;
      return tokens < needed;
    });
    if (candidates.length) {
      const id = candidates[Math.floor(rng(reward.seed + ':hero')() * candidates.length)]!;
      const progress = ((account.heroProgress ??= {})[id] ??= { stars: 1, tokens: 0 });
      progress.tokens = safeAdd(progress.tokens, reward.heroTokenCount);
      receipt.matchReward.heroTokens = { hero: id, count: reward.heroTokenCount };
    }
  }
  receipt.sovereignsGranted = sovereigns;
  receipt.warrants = baseWarrants + killWarrants;
  if (sovereigns > 0) account.sovereigns = safeAdd(account.sovereigns ?? 0, sovereigns);
  if (receipt.warrants > 0)
    await tx.creditWarrants(
      facts.accountId,
      receipt.warrants,
      'match_reward',
      facts.matchId,
      facts.occurredAt,
    );
  if (eligible && (await tx.drops.claim(facts.matchId, facts.accountId))) {
    receipt.dropOdds = {
      chance: policy.moduleChance,
      pity: 0,
      forced: false,
      tablesHash: createHash('sha256').update(JSON.stringify(policy)).digest('hex'),
    };
    receipt.drop = null;
    if (roll() < policy.moduleChance) {
      const total = policy.modulePool.reduce((sum, item) => sum + item.weight, 0);
      let value = roll() * total;
      const chosen = policy.modulePool.find((item) => (value -= item.weight) < 0)!;
      const itemId = `drop:${facts.matchId}:${facts.accountId}`;
      await tx.arsenal.grant({
        itemId,
        accountId: facts.accountId,
        kind: 'module',
        form: 'blueprint',
        defId: chosen.defId,
        soulbound: false,
        origin: 'drop',
        acquiredAt: facts.occurredAt,
      });
      account.itemSources[itemId] = { source: 'match', sourceId: receipt.id };
      receipt.itemIds = [itemId];
      receipt.drop = { kind: 'module', defId: chosen.defId, forced: false };
    }
  }
  const personal = settleCorpMaterials(tx, catalog, facts, receipt, materials);
  if (eligible) deliverMail(account, { id: receipt.id, source: 'match', at: facts.occurredAt, claimedAt: facts.occurredAt,
    sovereigns, warrants: receipt.warrants, materials: personal, ...(receipt.drop ? { moduleId: receipt.drop.defId } : {}), ...(receipt.matchReward.collectionReward ? { collection: receipt.matchReward.collectionReward } : {}) });
  return { materials, personal, eligible };
}
