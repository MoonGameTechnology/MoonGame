import { materialArt } from './collectionArt';
import type {
  CorpArsenalRecipe as Recipe,
  CorpArsenalProductionView as Recipes,
} from '../../packages/protocol/src/corpInfrastructure';
import { t } from '../../localization/runtime';
import { type CorpMembership } from './corp';
import {
  type WarehouseView,
  parseWarehouse,
  warehouseHtml,
  moduleCard,
} from './corpFacilitiesView';
import { CORP_MATERIAL_NAMES } from './corpMaterialsView';
import { esc, nfmt } from './format';
import { data } from './gameData';
import { readLocal, writeLocal } from './localStore';

type Battle = { id: string; name: string };
type Session = { base: string; token: string };
type Pending = { recipeId: string; requestId: string; quote: string };
const object = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v);
const validQuote = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
const amount = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const amounts = (v: unknown): v is Record<string, number> =>
  object(v) &&
  Object.entries(v).every(([id, n]) => Object.hasOwn(CORP_MATERIAL_NAMES, id) && amount(n));
export function parseRecipes(value: unknown): Recipes | null {
  if (
    !object(value) ||
    !amount(value.warehouseLevel) ||
    typeof value.canCraft !== 'boolean' ||
    !amounts(value.available) ||
    !Array.isArray(value.recipes)
  )
    return null;
  if (
    !value.recipes.every(
      (r) =>
        object(r) &&
        typeof r.defId === 'string' &&
        validQuote(r.quote) &&
        Object.hasOwn(data.modules, r.defId) &&
        amount(r.warehouseLevel) &&
        r.warehouseLevel > 0 &&
        amounts(r.materials) &&
        Object.keys(r.materials).length > 0 &&
        Object.values(r.materials).every((n) => n > 0),
    )
  )
    return null;
  if (new Set(value.recipes.map((r) => r.defId)).size !== value.recipes.length) return null;
  return value as unknown as Recipes;
}

function pendingOrder(key: string): Pending | null {
  try {
    const value: unknown = JSON.parse(readLocal(key) ?? 'null');
    return object(value) &&
      typeof value.recipeId === 'string' &&
      typeof value.requestId === 'string' &&
      validQuote(value.quote)
      ? { recipeId: value.recipeId, requestId: value.requestId, quote: value.quote }
      : null;
  } catch {
    return null;
  }
}

export function createCorpArmory(host: {
  session(): Promise<Session | null>;
  member(): CorpMembership | null;
  capacity(): number;
  battles(): Battle[];
  get(path: string): Promise<unknown>;
  paint(): void;
  notice(text: string): void;
  error(code: string): string;
  refresh(): Promise<void>;
}) {
  let stock: WarehouseView | null = null,
    catalog: Recipes | null = null;
  let match = '',
    fighter = '',
    ownerKey = '',
    loadedMember = '',
    revision = 0,
    loading = false,
    ordering = false;
  let pending: Pending | null = null;
  const owner = () => {
    const m = host.member();
    return m && m.role !== 'recruit' ? JSON.stringify([m.corpId, m.accountId]) : '';
  };
  function reset() {
    revision++;
    match = fighter = ownerKey = loadedMember = '';
    stock = catalog = pending = null;
    loading = false;
  }
  async function load(includeRecipes = true) {
    const identity = owner(),
      corp = host.member()?.corpId;
    if (!corp || !identity || !host.capacity()) {
      reset();
      return;
    }
    if (loadedMember !== identity) reset();
    loadedMember = identity;
    const token = ++revision;
    loading = true;
    host.paint();
    const auth = await host.session();
    if (token !== revision || owner() !== identity) return;
    if (!auth) {
      reset();
      host.paint();
      return;
    }
    const key = 'vd.corp-craft.' + JSON.stringify([auth.base, identity]);
    if (key !== ownerKey) {
      stock = catalog = null;
      match = fighter = '';
      ownerKey = key;
      includeRecipes = true;
      pending = pendingOrder(key);
    }
    if (match && !host.battles().some((b) => b.id === match)) match = fighter = '';
    const path = '/corp-arsenal/' + encodeURIComponent(corp);
    const [items, recipes] = await Promise.all([
      host.get(path + (match ? '?matchupId=' + encodeURIComponent(match) : '')),
      includeRecipes || !catalog ? host.get(path + '/recipes') : Promise.resolve(catalog),
    ]);
    const current = await host.session();
    if (token !== revision || identity !== owner()) return;
    if (current?.base !== auth.base || current.token !== auth.token) {
      reset();
      host.paint();
      return;
    }
    pending = pendingOrder(key);
    stock = parseWarehouse(items);
    catalog = parseRecipes(recipes);
    loading = false;
    if (!stock?.fighters.some((f) => f.accountId === fighter)) fighter = '';
    host.paint();
  }
  function canCraft(r: Recipe) {
    return (
      !!catalog?.canCraft &&
      catalog.warehouseLevel >= r.warehouseLevel &&
      Object.entries(r.materials).every(([id, n]) => (catalog?.available[id] ?? 0) >= n)
    );
  }
  function canRetry(id: string) {
    return pending?.recipeId === id;
  }
  async function craft(id: string, shownQuote: string) {
    const recipe = catalog?.recipes.find((r) => r.defId === id);
    pending = ownerKey ? pendingOrder(ownerKey) : null;
    if (
      ordering ||
      loading ||
      !ownerKey ||
      (pending
        ? !canRetry(id) || pending.quote !== shownQuote
        : !recipe || recipe.quote !== shownQuote || !canCraft(recipe))
    )
      return;
    const identity = owner(),
      key = ownerKey,
      corp = host.member()?.corpId;
    if (!corp || !identity) return;
    ordering = true;
    host.paint();
    try {
      const session = await host.session();
      if (
        !session ||
        owner() !== identity ||
        key !== 'vd.corp-craft.' + JSON.stringify([session.base, identity])
      )
        return;
      const order = pending ?? { recipeId: id, requestId: crypto.randomUUID(), quote: shownQuote };
      const retrying = !!pending;
      writeLocal(key, JSON.stringify(order));
      if (pendingOrder(key)?.requestId !== order.requestId) {
        host.notice(t('corp.armory.storage'));
        return;
      }
      pending = order;
      const response = await fetch(
        session.base + '/corp-arsenal/' + encodeURIComponent(corp) + '/craft',
        {
          method: 'POST',
          headers: { authorization: 'Bearer ' + session.token, 'content-type': 'application/json' },
          body: JSON.stringify(order),
        },
      );
      const value: unknown = await response.json();
      const success =
        response.ok && object(value) && value.ok === true && typeof value.itemId === 'string';
      const rejected =
        response.status >= 400 &&
        response.status < 500 &&
        object(value) &&
        typeof value.error === 'string';
      // Authentication, authorization and rate-limit checks precede receipt lookup. On a
      // retry they cannot tell us whether the original order committed.
      const resolved =
        success || (rejected && (!retrying || ![401, 403, 429].includes(response.status)));
      if (resolved && pendingOrder(key)?.requestId === order.requestId) writeLocal(key, 'null');
      if (key !== ownerKey || identity !== owner()) return;
      pending = pendingOrder(key);
      host.notice(
        success
          ? t('arsenal.craft.done')
          : rejected
            ? host.error(String(value.error))
            : t('corp.armory.uncertain'),
      );
    } catch {
      if (key === ownerKey && identity === owner()) host.notice(t('corp.armory.uncertain'));
    } finally {
      try {
        if (key === ownerKey && identity === owner()) await host.refresh();
      } finally {
        ordering = false;
        host.paint();
      }
    }
  }
  function html(busy: boolean) {
    const lock = busy || ordering;
    if ((!loadedMember && busy) || (loadedMember && loadedMember !== owner()))
      return warehouseHtml(null, [], '', '', true, true);
    const inventory = warehouseHtml(
      stock,
      host.battles(),
      match,
      fighter,
      lock || loading,
      loading,
    );
    const retry = pending
      ? `<p class="cb-note" role="status">${esc(t('corp.armory.uncertain'))}</p><button class="btn-second" data-corpact="craft-item" data-corparg="${esc(pending.recipeId)}" data-craft-quote="${esc(pending.quote)}" data-craft-retry${lock || loading ? ' disabled' : ''}>${esc(t('corp.armory.retry'))}</button>`
      : '';
    if (!catalog)
      return (
        inventory +
        retry +
        (loading
          ? ''
          : `<p class="cb-note">${esc(t('corp.armory.recipes-unavailable'))}</p>${stock ? `<button type="button" class="btn-second" data-corpact="refresh">${esc(t('corp.buildings.refresh'))}</button>` : ''}`)
      );
    const rows = catalog.recipes
      .map((r) => {
        const cost = Object.entries(r.materials)
          .map(
            ([id, n]) =>
              `<small>${materialArt(id)}${esc(t(CORP_MATERIAL_NAMES[id]!))} · ${nfmt(n)} · ${esc(t('corp.materials.have', { n: nfmt(catalog!.available[id] ?? 0) }))}</small>`,
          )
          .join('');
        return `<li>${moduleCard(r.defId, cost + `<small>${esc(t('corp.armory.level', { n: r.warehouseLevel }))}</small>`)}<button class="btn-second" data-corpact="craft-item" data-corparg="${esc(r.defId)}" data-craft-quote="${esc(r.quote)}"${lock || loading || pending || !canCraft(r) ? ' disabled' : ''}>${esc(t('arsenal.craft'))}</button></li>`;
      })
      .join('');
    return (
      inventory +
      `<section class="cf-workshop"><h4>${esc(t('corp.armory.production'))}</h4>${catalog.canCraft ? '' : `<p class="cb-note">${esc(t('corp.armory.manager'))}</p>`}${retry}<ul class="cf-stock">${rows}</ul></section>`
    );
  }
  return {
    load,
    craft,
    html,
    reset,
    busy: () => ordering,
    async selectMatch(id: string) {
      if (loading || ordering || (id && !host.battles().some((b) => b.id === id))) return;
      match = id;
      fighter = '';
      stock = null;
      await load(false);
    },
    selectFighter(id: string) {
      fighter = stock?.fighters.some((f) => f.accountId === id) ? id : '';
    },
    rent(id: string) {
      const item = stock?.items.find((i) => i.itemId === id);
      return loadedMember &&
        loadedMember === owner() &&
        !loading &&
        !ordering &&
        stock?.canLend &&
        host.battles().some((b) => b.id === match) &&
        fighter &&
        item &&
        !item.busy &&
        item.durability !== 0 &&
        stock.used < stock.capacity
        ? { corpId: host.member()!.corpId, itemId: id, matchupId: match, accountId: fighter }
        : null;
    },
  };
}
