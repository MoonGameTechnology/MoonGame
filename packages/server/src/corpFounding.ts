import { accountLevel, type CorpFoundingView } from '@void/protocol';
import type { CommanderStore } from './store/types';
import type { MetaEconomyStore } from './metaEconomyStore';
import { premiumActive } from './metaStoreTerms';

export type ReadCorpFounding = (accountId: string) => Promise<CorpFoundingView | null>;

export function corpFoundingReader(
  economy: Pick<MetaEconomyStore, 'read'>, commanders: Pick<CommanderStore, 'xpOf'>, now = Date.now,
): ReadCorpFounding {
  return async (id) => {
    const account = await economy.read(id);
    const at = now();
    if (!premiumActive(account, at)) return null;
    const { level } = accountLevel(await commanders.xpOf(id));
    return { level, hasFounder: (account.premiumAddons?.founder ?? 0) > at };
  };
}

/** A temporarily unavailable entitlement must not prevent browsing or applying. */
export async function corpFoundingForView(
  read: ReadCorpFounding | undefined, accountId: string, membership: unknown,
): Promise<CorpFoundingView | null> {
  if (membership !== null || !read) return null;
  return read(accountId).catch(() => null);
}
