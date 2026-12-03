import { randomUUID } from 'node:crypto';
import type { CorpArsenalRecipe, CorpArsenalProductionView } from '@void/protocol';
import { CORP_BUILDINGS } from './corpConstruction';
import { corpArsenalRecipes } from './corpArsenalRecipes';
import { trimCorpMaterialHistory } from './corpMaterials';
import { metaEconomyFingerprint } from './metaEconomyIdentity';
import type { MetaEconomyStore } from './metaEconomyStore';
import { PostgresCorpStore, type CorpStore } from './store';

export interface CorpArsenalProductionDeps {
  corps: Pick<CorpStore, 'getCorp' | 'membershipOf'>;
  store: MetaEconomyStore;
}

type Refusal = {
  ok: false;
  code:
    | 'E_FORBIDDEN'
    | 'E_CORP_RECIPE'
    | 'E_CORP_PRICE'
    | 'E_CORP_WAREHOUSE_REQUIRED'
    | 'E_CORP_MATERIALS'
    | 'E_IDEMPOTENCY_CONFLICT';
};
type Success = { ok: true; itemId: string };
const warehouse = CORP_BUILDINGS.find((b) => b.id === 'warehouse')!;

/** The corporations authority owns role and completed facilities. The game database owns
 * every financial write, including the actual item and its retry receipt. */
export class CorpArsenalProduction {
  constructor(private readonly deps: CorpArsenalProductionDeps) {}

  private async access(actor: string, corpId: string, corps = this.deps.corps) {
    const member = await corps.membershipOf(actor);
    if (!member || member.corpId !== corpId || member.role === 'recruit') return null;
    const corp = await corps.getCorp(corpId);
    if (!corp) return null;
    // The existing signed getCorp RPC publishes completed loan capacity; unbuilt or
    // unknown capacities unlock no recipes. The actual level prices stay server-side.
    const level =
      warehouse.levels.findIndex((l) => l.warehouseItems === (corp.warehouseItems ?? 0)) + 1;
    return { level, manager: member.role === 'head' || member.role === 'officer' };
  }

  async view(actor: string, corpId: string): Promise<CorpArsenalProductionView | null> {
    const access = await this.access(actor, corpId);
    if (!access) return null;
    const treasury = await this.deps.store.read('corp:' + corpId);
    return {
      warehouseLevel: access.level,
      canCraft: access.manager && access.level > 0,
      available: treasury.corpMaterials?.available ?? {},
      recipes: corpArsenalRecipes,
    };
  }

  async craft(
    actor: string,
    corpId: string,
    requestId: string,
    recipeId: string,
    quote: string,
  ): Promise<Success | Refusal> {
    const member = await this.deps.corps.membershipOf(actor);
    if (member?.corpId !== corpId || (member.role !== 'head' && member.role !== 'officer'))
      return { ok: false, code: 'E_FORBIDDEN' };
    const accountId = 'corp:' + corpId;
    const receipt = 'corp-arsenal:' + metaEconomyFingerprint([corpId, actor, requestId]);
    const fingerprint = metaEconomyFingerprint([recipeId, quote]);
    return this.deps.store.transaction([accountId], async (tx) => {
      // Re-read authority after taking the treasury lock. A queued command must not
      // retain an officer's privileges. Do not exhaust a shared pool on nested reads.
      const corps =
        tx.connectionFor && this.deps.corps instanceof PostgresCorpStore
          ? this.deps.corps.forReadTransaction(tx.connectionFor)
          : this.deps.corps;
      const access = await this.access(actor, corpId, corps);
      if (!access?.manager) return { ok: false, code: 'E_FORBIDDEN' };
      const previous = await tx.receipt(receipt);
      if (previous)
        return previous.fingerprint === fingerprint
          ? (previous.response as Success)
          : { ok: false, code: 'E_IDEMPOTENCY_CONFLICT' };
      const recipe: CorpArsenalRecipe | undefined = corpArsenalRecipes.find(
        (r) => r.defId === recipeId,
      );
      if (!recipe) return { ok: false, code: 'E_CORP_RECIPE' };
      if (quote !== recipe.quote) return { ok: false, code: 'E_CORP_PRICE' };
      if (access.level < recipe.warehouseLevel)
        return { ok: false, code: 'E_CORP_WAREHOUSE_REQUIRED' };
      const bank = tx.account(accountId).corpMaterials;
      const costs = Object.entries(recipe.materials);
      if (!bank || costs.some(([id, n]) => (bank.available[id] ?? 0) < n))
        return { ok: false, code: 'E_CORP_MATERIALS' };
      const itemId = 'corp-craft:' + randomUUID(),
        at = Date.now();
      for (const [id, n] of costs) bank.available[id] = bank.available[id]! - n;
      await tx.arsenal.grant({
        accountId: corpId,
        itemId,
        kind: 'module',
        form: 'instance',
        defId: recipe.defId,
        soulbound: true,
        origin: 'craft',
        acquiredAt: at,
      });
      bank.history.push({
        id: itemId,
        at,
        kind: 'arsenal',
        status: 'spent',
        amounts: Object.fromEntries(costs.map(([id, n]) => [id, -n])),
      });
      trimCorpMaterialHistory(bank);
      const result = { ok: true as const, itemId };
      await tx.saveReceipt(receipt, fingerprint, result);
      return result;
    });
  }
}
