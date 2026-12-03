/**
 * ONB-28 — the reward of academy act X «Graduation» beyond the usual act payment
 * (owner's resolution 2026-12-03): one module blueprint and one scientist, both chosen by
 * the player once. The blueprint is soulbound; the scientist gets exactly the shards that
 * unlock them, so the academy ends with a second scientist.
 *
 * The act is reported by the client like every lesson (`/profiles/rewards/tutorial/:id`):
 * the choice opens only after that claim is recorded (`training:graduation`), and a
 * counter makes it once per account. Validation is a pure function, so the refusals are
 * tested without a store.
 */
import {
  grantScientistShards,
  type MetaEconomyAccount,
  type MetaCommandReceipt,
} from '@void/protocol';
import { scientistCollection, scientistThresholds } from './commanderCollection';
import type { MetaEconomyCatalog } from './metaEconomyCatalog';
import type { MetaEconomyTransaction } from './metaEconomyStore';

export interface GraduationChoice {
  requestId: string;
  module: string;
  scientist: string;
}

export const GRADUATION_LESSON = 'training:graduation';
export const GRADUATION_REWARD = 'graduation:reward';

/** Shards that unlock `scientist` from what the account holds; 0 when already unlocked. */
export function shardsToUnlock(account: MetaEconomyAccount, scientist: string): number {
  const have = scientistCollection(account)[scientist] ?? 0;
  return Math.max(0, (scientistThresholds[scientist] ?? 0) - have);
}

/** Why the choice is refused, or `null`. Stable codes only (fail-secure). */
export function graduationRefusal(
  account: MetaEconomyAccount,
  offer: MetaEconomyCatalog['graduation'],
  choice: GraduationChoice,
): string | null {
  if (!offer) return 'E_UNAVAILABLE';
  if (!account.counters[GRADUATION_LESSON]) return 'E_GRADUATION_LOCKED';
  if (account.counters[GRADUATION_REWARD]) return 'E_GRADUATION_CLAIMED';
  if (!offer.modules.includes(choice.module)) return 'E_GRADUATION_CHOICE';
  if (!offer.scientists.includes(choice.scientist)) return 'E_GRADUATION_CHOICE';
  if (shardsToUnlock(account, choice.scientist) === 0) return 'E_GRADUATION_CHOICE';
  return null;
}

/** Grant a validated choice: the blueprint into the arsenal, the shards to the scientist. */
export async function grantGraduationReward(
  tx: MetaEconomyTransaction,
  accountId: string,
  account: MetaEconomyAccount,
  choice: GraduationChoice,
  receipt: MetaCommandReceipt,
): Promise<void> {
  const itemId = `academy:${accountId}:graduation:module`;
  await tx.arsenal.grant({
    itemId,
    accountId,
    kind: 'module',
    form: 'blueprint',
    defId: choice.module,
    soulbound: true,
    origin: 'academy',
    acquiredAt: receipt.at,
  });
  account.itemSources[itemId] = { source: 'academy', sourceId: GRADUATION_REWARD };
  const amount = shardsToUnlock(account, choice.scientist);
  const threshold = scientistThresholds[choice.scientist]!;
  (account.scientistShards ??= {})[choice.scientist] = grantScientistShards(
    account.scientistShards[choice.scientist] ?? 0,
    amount,
    threshold,
  );
  account.counters[GRADUATION_REWARD] = 1;
  receipt.itemIds = [itemId];
  receipt.graduation = {
    module: choice.module,
    scientist: choice.scientist,
    scientistShards: amount,
  };
}

/** The choice the account may still make, for the economy view; empty when there is none. */
export function graduationView(
  account: MetaEconomyAccount,
  offer: MetaEconomyCatalog['graduation'],
): { graduation?: { modules: string[]; scientists: Array<{ id: string; shards: number }> } } {
  if (!offer || !account.counters[GRADUATION_LESSON] || account.counters[GRADUATION_REWARD])
    return {};
  const scientists = offer.scientists
    .map((id) => ({ id, shards: shardsToUnlock(account, id) }))
    .filter((s) => s.shards > 0);
  return scientists.length ? { graduation: { modules: [...offer.modules], scientists } } : {};
}
