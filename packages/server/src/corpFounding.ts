import { accountLevel, type CorpFoundingView } from '@void/protocol';
import type { CommanderStore } from './store/types';
import type { MetaEconomyStore } from './metaEconomyStore';
import { accountCreationRoles } from './accountCreationRoles';
import { premiumActive } from './metaStoreTerms';

export type ReadCorpFounding = (accountId: string) => Promise<CorpFoundingView | null>;

export function corpFoundingReader(
  economy: Pick<MetaEconomyStore, 'read'>, commanders: Pick<CommanderStore, 'xpOf'>, now = Date.now,
): ReadCorpFounding {
  const role = accountCreationRoles();
  return async (id) => {
    const decision = await role(id, 'corporation');
    const account = await economy.read(id);
    const at = now();
    const premium = premiumActive(account, at);
    if (!premium && decision === undefined) return null;
    const { level } = accountLevel(await commanders.xpOf(id));
    return {
      level,
      hasFounder: premium && (account.premiumAddons?.founder ?? 0) > at,
      ...(decision === undefined ? {} : { operatorDecision: decision }),
    };
  };
}

/** A temporarily unavailable entitlement must not prevent browsing or applying. */
export async function corpFoundingForView(
  read: ReadCorpFounding | undefined, accountId: string, membership: unknown,
): Promise<CorpFoundingView | null> {
  if (membership !== null || !read) return null;
  return read(accountId).catch(() => null);
}
