import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { MatchRewardPlayer, MatchRewardProgress } from './matchRewardProgress';
import { matchRewardPolicySchema } from './matchRewardPolicy';

const counter = z.number().int().min(0).max(1_000_000_000);
export const finalRewardFactsSchema = z
  .object({
    policy: matchRewardPolicySchema,
    formatFactor: z.number().int().min(10000).max(17500).optional(),
    heroTokenCount: z.union([z.literal(1), z.literal(3)]).optional(),
    reason: z.enum(['active', 'eliminated', 'inactive', 'no-contribution']),
    score: counter,
    kills: counter,
    veteranPoints: counter,
    seed: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .strict();
export type FinalRewardFacts = z.infer<typeof finalRewardFactsSchema>;

export function finalRewardReason(
  ledger: MatchRewardProgress,
  row: MatchRewardPlayer | undefined,
  contribution: number,
  timeScale: number,
  endedAt: number,
): FinalRewardFacts['reason'] {
  const policy = ledger.policy;
  const end = row?.endedAt ?? endedAt;
  const duration = Math.max(0, end - (row?.startedAt ?? end));
  const scale = Number.isFinite(timeScale) && timeScale > 0 ? timeScale : 1;
  const window = Math.min(
    duration,
    policy.maxAbsenceMs * scale,
    Math.max(duration * policy.finalPresence, policy.presenceGraceMs * scale),
  );
  const present =
    row?.lastOrderAt !== undefined && row.lastOrderAt >= end - window && row.lastOrderAt <= end;
  const meaningful =
    !!row && row.orders >= policy.minimumOrders && contribution >= policy.minimumContribution;
  return !meaningful
      ? 'no-contribution'
      : !present
        ? 'inactive'
        : row?.eliminated
          ? 'eliminated'
          : 'active';
}

export function finalRewardFacts(
  ledger: MatchRewardProgress,
  row: MatchRewardPlayer | undefined,
  contribution: number,
  timeScale: number,
  endedAt: number,
  humans = 0,
): FinalRewardFacts {
  const policy = structuredClone(ledger.policy);
  const group = humans >= 10 ? 135 : humans >= 6 ? 120 : humans >= 3 ? 110 : 100;
  return {
    policy,
    ...(policy.formatTempo ? { formatFactor: humans < 2 ? 10000 : Math.min(17500, policy.formatTempo * group) } : {}),
    reason: finalRewardReason(ledger, row, contribution, timeScale, endedAt),
    score: row?.peakScore ?? 0,
    kills: row?.kills ?? 0,
    veteranPoints: row?.veteranPoints ?? 0,
    // Committed in the immutable delivery envelope before any roll. Retries reuse it.
    seed: randomBytes(32).toString('hex'),
  };
}
