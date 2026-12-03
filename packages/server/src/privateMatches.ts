import { randomUUID } from 'node:crypto';
import type { MetaEconomyStore } from './metaEconomyStore';
import { hashPassword, verifyPassword } from './password';
import type { Identity } from './matchApi';
import { metaEconomyFingerprint } from './metaEconomyIdentity';

export function privateMatches(
  store: MetaEconomyStore,
  entitled: (id: string) => Promise<boolean>,
  seated: (match: string, login: string) => Promise<string | null>,
) {
  const membership = (match: string, id: string) =>
    'private-guest:' + metaEconomyFingerprint([match, id]);
  return {
    entitled,
    async reserve(who: Identity, password: string) {
      const match = 'private-' + randomUUID();
      const hash = await hashPassword(password);
      await store.transaction([who.accountId], (tx) =>
        tx.saveReceipt('private-room:' + match, 'v1', { owner: who.accountId, hash }),
      );
      return match;
    },
    async joined(match: string, who: Identity) {
      const key = membership(match, who.accountId);
      await store.transaction([who.accountId], async (tx) => {
        if (!(await tx.receipt(key))) await tx.saveReceipt(key, 'v1', true);
      });
    },
    async admits(match: string, who: Identity, password: unknown) {
      const record = (await store.receipt('private-room:' + match))?.response as
        { owner: string; hash: string } | undefined;
      if (!record) return false;
      if (who.accountId === record.owner) return true;
      if (
        (await store.receipt(membership(match, who.accountId))) &&
        (await seated(match, who.login))
      )
        return true;
      return (
        typeof password === 'string' &&
        password.length >= 4 &&
        password.length <= 128 &&
        verifyPassword(password, record.hash)
      );
    },
  };
}
