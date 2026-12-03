import type { MetaEconomyAccount, MetaStoreOfferView } from '@void/protocol';
import type { ArsenalItem } from '@void/shared-core';
import type { MetaEconomyCatalog, MetaStoreOffer } from './metaEconomyCatalog';

export const DAY = 86_400_000;

export function premiumActive(account: MetaEconomyAccount, now: number): boolean {
  return (account.premiumUntil ?? 0) > now;
}

/** What the offer costs this account now and why it cannot be bought, if it cannot. */
export function storeTerms(
  catalog: MetaEconomyCatalog,
  id: string,
  offer: MetaStoreOffer,
  account: MetaEconomyAccount,
  items: readonly ArsenalItem[],
  now: number,
): {
  price: number;
  fullPrice: number;
  missing: string[];
  blocked?: MetaStoreOfferView['blocked'];
} {
  const bought = account.counters[`offer:${id}`] ?? 0;
  const missing = (offer.modules ?? []).filter(
    (defId) => !items.some((item) => item.defId === defId),
  );
  const fullPrice = offer.modules
    ? missing.reduce((sum, defId) => sum + catalog.store.modulePrices[defId]!, 0)
    : offer.price!;
  const price = Math.round((fullPrice * (100 - (offer.discountPercent ?? 0))) / 100);
  const season = offer.premiumSeason
    ? catalog.seasons.find((row) => row.id === offer.premiumSeason)
    : undefined;
  let blocked: MetaStoreOfferView['blocked'];
  if (offer.addon && (account.premiumAddons?.[offer.addon] ?? 0) > now) blocked = 'owned';
  else if (offer.addon && !premiumActive(account, now)) blocked = 'premium';
  else if (offer.limit !== undefined && bought >= offer.limit) blocked = 'limit';
  else if (offer.modules && missing.length === 0) blocked = 'owned';
  else if (season && account.season[season.id]?.premium) blocked = 'owned';
  else if (season && (now < season.startsAt || now >= season.startsAt + season.durationDays * DAY))
    blocked = 'season';
  return { price, fullPrice, missing, ...(blocked ? { blocked } : {}) };
}
