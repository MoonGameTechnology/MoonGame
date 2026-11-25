/**
 * The account's first pack of Sovereigns ◆ credits more (TEC-10, `docs/time-economy-roadmap.md`,
 * decision 10: «одна выгодная первая покупка на аккаунт: ◆ ×2,5 к пакету»): the pack's base and
 * gift, times the catalog's `firstPackFactor`, rounded down. Once per account: the counter
 * `first-pack` marks it. What a pack actually credited is kept per command, so its refund takes
 * back exactly that and no more.
 */
import type { MetaEconomyAccount } from '@void/protocol';

const FIRST = 'first-pack';
/** Command ids are validated keys (`validKey` in `metaEconomy.ts`): safe as a counter name. */
const credited = (commandId: string): string => `pack-credit:${commandId}`;

/** ◆ this pack grant credits; marks the first pack and remembers the amount. */
export function packCredit(
  account: MetaEconomyAccount,
  product: { sovereigns?: number; bonusSovereigns?: number },
  commandId: string,
  factor: number | undefined,
): number {
  const base = (product.sovereigns ?? 0) + (product.bonusSovereigns ?? 0);
  const first = factor !== undefined && factor > 1 && !account.counters[FIRST];
  const amount = first ? Math.floor(base * factor) : base;
  if (first) account.counters[FIRST] = 1;
  account.counters[credited(commandId)] = amount;
  return amount;
}

/** ◆ a refund of the grant `commandId` takes back: what it credited (older grants — the pack). */
export function packRefund(
  account: MetaEconomyAccount,
  product: { sovereigns?: number; bonusSovereigns?: number },
  commandId: string,
): number {
  return account.counters[credited(commandId)] ?? (product.sovereigns ?? 0) + (product.bonusSovereigns ?? 0);
}
