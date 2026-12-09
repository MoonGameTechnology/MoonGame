import { grantAssemblyShards, type MetaEconomyAccount } from '@void/protocol';
import type { GameData } from '@void/shared-core';
import type { ArsenalStore } from './store';

/**
 * HPR-1.7.3 (§0.40 hero-progression-roadmap.md) — a flagship hull is assembled from shards,
 * like a scientist. The counter lives on the account (`hullShards`), the threshold is data
 * (`flagshipShards` on the hull), and an assembled hull is an arsenal blueprint for good:
 * the hero is offered it from the next match on, because the core reads the arsenal snapshot.
 *
 * Shards past the threshold give nothing: a source asks {@link hullShardsNeeded} first and
 * gives no shards of a hull that is already assembled.
 */

/** The slice of the catalog assembly reads: hulls with their trait and threshold. */
export type FlagshipUnits = Record<string, Pick<GameData['units'][string], 'traits' | 'flagshipShards'>>;

/** Every flagship hull with its assembly threshold, in data order. */
export function flagshipHullThresholds(data: { units: FlagshipUnits }): Record<string, number> {
  return Object.fromEntries(
    Object.entries(data.units).flatMap(([id, def]) =>
      def.flagshipShards !== undefined && def.traits.includes('flagship') ? [[id, def.flagshipShards]] : [],
    ),
  );
}

/** Shards still missing for the hull; 0 once assembled or for anything that is not one. */
export function hullShardsNeeded(account: MetaEconomyAccount, hullId: string, data: { units: FlagshipUnits }): number {
  const threshold = flagshipHullThresholds(data)[hullId];
  return threshold === undefined ? 0 : Math.max(0, threshold - (account.hullShards?.[hullId] ?? 0));
}

/** Credit shards to the hull; returns how many were taken (the overflow is not). */
export function grantHullShards(
  account: MetaEconomyAccount,
  hullId: string,
  amount: number,
  data: { units: FlagshipUnits },
): number {
  const threshold = flagshipHullThresholds(data)[hullId];
  if (threshold === undefined) throw new RangeError('E_NOT_FLAGSHIP');
  const before = account.hullShards?.[hullId] ?? 0;
  const after = grantAssemblyShards(before, amount, threshold);
  if (after !== before) (account.hullShards ??= {})[hullId] = after;
  return after - before;
}

/** Hulls whose shards reached the threshold. */
export function assembledHulls(account: MetaEconomyAccount, data: { units: FlagshipUnits }): string[] {
  return Object.entries(flagshipHullThresholds(data))
    .filter(([id, threshold]) => (account.hullShards?.[id] ?? 0) >= threshold)
    .map(([id]) => id);
}

/** Put every assembled hull into the arsenal. Idempotent: the item id is fixed per account
 *  and hull, and the store's grant is first-write-wins, so a retry after a crash between the
 *  shard write and this call repairs the arsenal without a duplicate. Soulbound: an assembled
 *  hull is the reward itself, not a copy for the auction. */
export async function grantAssembledHulls(
  store: ArsenalStore,
  accountId: string,
  account: MetaEconomyAccount,
  data: { units: FlagshipUnits },
  now: number,
): Promise<string[]> {
  const hulls = assembledHulls(account, data);
  for (const hullId of hulls)
    await store.grant({
      itemId: `flagship:${accountId}:${hullId}`,
      accountId,
      kind: 'hull',
      form: 'blueprint',
      defId: hullId,
      soulbound: true,
      origin: 'craft',
      acquiredAt: now,
    });
  return hulls;
}
