import type { MetaCommandReceipt, CorpMaterialBank } from '@void/protocol';
import type { MatchRewardFacts } from './metaEconomy';
import type { MetaEconomyTransaction } from './metaEconomyStore';
import type { MetaEconomyCatalog } from './metaEconomyCatalog';
import { trimCorpMaterialHistory } from './corpMaterials';

export const matchTreasury = (stores: Pick<import('./persistence').Stores, 'corpStore' | 'userStore'>) =>
  async (accountId: string, at: number) => {
    const corp = await stores.corpStore.rewardCorpAt(accountId, at);
    return corp ? { ...corp, login: (await stores.userStore.findById(accountId))?.login ?? '' } : null;
  };

/** Split a server roll inside the same transaction as the personal award and
 * its unique settlement receipt. Old sealed envelopes keep their original terms. */
export function settleCorpMaterials(
  tx: MetaEconomyTransaction,
  catalog: MetaEconomyCatalog,
  facts: MatchRewardFacts,
  receipt: MetaCommandReceipt,
  rolled: Record<string, number>,
): Record<string, number> {
  const target = facts.treasury;
  if (target === undefined || facts.kind !== 'final') return rolled;
  const personal = { ...rolled };
  const amounts: Record<string, number> = {};
  for (const [id, n] of Object.entries(rolled)) {
    if (catalog.materials[id]?.purpose !== 'corporation' || !n) continue;
    delete personal[id];
    amounts[id] = n;
  }
  if (!Object.keys(amounts).length) return personal;
  if (!target) {
    receipt.corpUnassigned = true;
    return personal;
  }
  const owner = tx.account(`corp:${target.corpId}`);
  const bank: CorpMaterialBank = (owner.corpMaterials ??= { available: {}, history: [] });
  for (const [id, n] of Object.entries(amounts)) {
    const total = (bank.available[id] ?? 0) + n;
    if (n < 0 || !Number.isSafeInteger(total)) throw new Error('E_META_LIMIT');
    bank.available[id] = total;
  }
  const day = Math.floor(facts.occurredAt / 86_400_000);
  const cutoff = Math.floor(receipt.at / 86_400_000) - 6;
  bank.daily = (bank.daily ?? []).filter(r => r.day >= cutoff);
  if (day >= cutoff && target.login) {
    const row = bank.daily.find(r => r.day === day && r.login === target.login);
    if (!row) bank.daily.push({ day, login: target.login, amounts: { ...amounts } });
    else for (const [id, n] of Object.entries(amounts)) row.amounts[id] = (row.amounts[id] ?? 0) + n;
  }
  bank.history.push({
    id: receipt.id, kind: 'match', status: 'complete', at: facts.occurredAt,
    match: { id: facts.matchId, login: target.login }, amounts,
  });
  trimCorpMaterialHistory(bank);
  receipt.treasury = { name: target.name, amounts };
  return personal;
}
