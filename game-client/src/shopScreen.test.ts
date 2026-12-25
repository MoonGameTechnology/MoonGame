import { currencyIcon } from './currencyIcons';
import { createSovereignWallet } from './sovereignWallet';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../localization/runtime';
import type { CommerceOffer } from '../../packages/protocol/src/commerce';
import type { MetaCorpStyleView } from '../../packages/protocol/src/corpStyle';
import type {
  MetaEconomyView,
  MetaStoreOfferView,
} from '../../packages/protocol/src/metaEconomyView';
import { CORP_ART_BUILDINGS, corpArt } from './corpArt';
import { initShop, shopDetailHtml, shopHtml, type ShopHost, type ShopState } from './shopScreen';

import { resumeMatchPurchases, setSpeedupAuth } from './speedupClient';
vi.mock('./netSession', () => ({ serverMatchId: () => 'm1' }));
vi.mock('./toastStack', () => ({ queueNotice: vi.fn() }));

beforeAll(() => setLocale('ru'));
afterEach(() => vi.unstubAllGlobals());

const NOW = Date.UTC(2026, 9, 20, 12);
const DAY = 86_400_000;

const pack = (id: string, sovereigns: number, bonus = 0): CommerceOffer => ({
  productId: id,
  catalogVersion: 'v',
  source: 'payment',
  nameKey: `commerce.offer.${id}.name`,
  contentsKey: `commerce.offer.${id}.contents`,
  contents: { soulbound: true, sovereigns, ...(bonus ? { bonusSovereigns: bonus } : {}) },
  available: false,
  unavailableReason: 'E_COMMERCE_UNAVAILABLE',
});
const OFFERS: CommerceOffer[] = [
  pack('sovereigns_100', 100),
  pack('sovereigns_1440', 1200, 240),
  {
    productId: 'rewarded_supply',
    catalogVersion: 'v',
    source: 'rewarded_ad',
    nameKey: 'commerce.offer.rewarded_supply.name',
    contentsKey: 'commerce.offer.rewarded_supply.contents',
    contents: { soulbound: true, materials: { ferroalloys: 2, energy_cells: 1 } },
    dailyLimit: 2,
    available: false,
  },
];

const STORE: MetaStoreOfferView[] = [
  { id: 'premium_7', category: 'premium', price: 149, premiumDays: 7, bought: 0 },
  { id: 'premium_30', category: 'premium', price: 449, premiumDays: 30, bought: 0 },
  {
    id: 'season_frontier_fleet',
    category: 'premium',
    price: 690,
    premiumSeason: 'frontier',
    bought: 0,
  },
  {
    id: 'pack_defense_v2',
    category: 'modules',
    price: 1275,
    fullPrice: 1500,
    modules: [
      { defId: 'shield_booster', owned: true },
      { defId: 'intercept_turret', owned: false },
    ],
    bought: 0,
  },
  {
    id: 'module_targeting_array_v2',
    category: 'modules',
    price: 1500,
    modules: [{ defId: 'targeting_array', owned: false }],
    bought: 0,
  },
  {
    id: 'module_siege_platform_v2',
    category: 'modules',
    price: 1500,
    modules: [{ defId: 'siege_platform', owned: false }],
    bought: 0,
  },
  {
    id: 'module_shield_booster_v2',
    category: 'modules',
    price: 0,
    modules: [{ defId: 'shield_booster', owned: true }],
    bought: 1,
    blocked: 'owned',
  },
  {
    id: 'materials_ferroalloys',
    category: 'materials',
    price: 120,
    materials: { ferroalloys: 30 },
    bought: 0,
  },
  {
    id: 'corp_style_imperial_gothic_v2',
    category: 'styles',
    price: 2500,
    corpStyle: 'imperial_gothic',
    bought: 0,
  },
  { id: 'corp_style_high_tech_v2', category: 'styles', price: 2500, corpStyle: 'high_tech', bought: 0 },
  { id: 'corp_backdrop_nebula_v2', category: 'styles', price: 1500, corpBackdrop: 'nebula', bought: 0 },
];

function view(over: Partial<MetaEconomyView> = {}): MetaEconomyView {
  return {
    catalogVersion: 'v',
    materials: [
      { id: 'ferroalloys', nameKey: 'meta.material.ferroalloys', tradable: 0, soulbound: 0 },
      { id: 'energy_cells', nameKey: 'meta.material.energy_cells', tradable: 0, soulbound: 0 },
    ],
    recipes: [
      {
        id: 'siege_platform',
        defId: 'siege_platform',
        ingredients: [
          { materialId: 'ferroalloys', required: 25, tradable: 0, soulbound: 0 },
          { materialId: 'energy_cells', required: 8, tradable: 0, soulbound: 0 },
        ],
        canCraft: false,
        requiresSoulbound: true,
        salvage: [],
      },
    ],
    supplyGoal: null,
    items: [],
    salvageableItemIds: [],
    seasons: [],
    cosmetics: [],
    sovereigns: 300,
    premiumUntil: null,
    store: STORE,
    premiumPerks: { dailySovereigns: 5, extraDailyAds: 1 },
    premiumDaily: null,
    ads: { used: 1, limit: 2 },
    ...over,
  };
}

function state(over: Partial<ShopState> = {}): ShopState {
  return {
    view: view(),
    offers: OFFERS,
    guest: false,
    canSignIn: true,
    busy: false,
    tab: 'sovereigns',
    pick: undefined,
    confirm: false,
    status: null,
    notice: null,
    dailyNotice: null,
    wide: true,
    warrants: 340,
    now: NOW,
    corpStyle: null,
    ...over,
  };
}

/** Корпорация игрока, как её отдаёт `/meta-economy/corp-style`. */
const corp = (head: boolean, owned: string[] = [], active = 'standard'): MetaCorpStyleView => ({
  head,
  active,
  backdrop: 'orbit',
  owned,
});

describe('магазин — разметка', () => {
  it('при старом каталоге скрывает барабан и наборы карточек, оставляет материалы', () => {
    const old = view({
      cardWheel: { price: 500 } as MetaEconomyView['cardWheel'],
      materials: [...view().materials, { id: 'card_speed_1h', nameKey: 'meta.card.speed_1h', tradable: 1, soulbound: 0, card: { kind: 'speedup', hours: 1 } }],
      store: [...STORE, { id: 'cards_speed_1h_x5_v2', category: 'materials', price: 1500, bought: 0, materials: { card_speed_1h: 5 } }],
    });
    const html = shopHtml(state({ tab: 'materials', view: old }));
    expect(html).not.toContain('data-sh-tab="wheel"');
    expect(html).not.toContain('cards_speed_1h_x5_v2');
    expect(html).toContain('data-sh-tab="materials"');
    expect(shopHtml(state({ tab: 'wheel', view: old }))).not.toContain('data-sh-spin');
  });

  it.each([true, false])('Суверены: вместо фиатных предложений заглушка (wide=%s)', (wide) => {
    const s = state({ wide, pick: 'sovereigns_100', confirm: true,
      offers: OFFERS.map(o => ({ ...o, available: true, unavailableReason: undefined })) });
    const html = shopHtml(s);
    expect(html).toContain('Покупки за реальные деньги временно недоступны.');
    expect(html).toContain('role="status"');
    expect(html).not.toContain('data-sh-pick=');
    expect(html).not.toContain('data-sh-buy');
    expect(html).not.toContain('sh-detail');
    expect(html).not.toContain('Лучшая цена');
    expect(html).not.toContain('в подарок');
    expect(shopDetailHtml(s)).toBe('');
    // The wallet and the remaining shop tabs stay accessible.
    expect(html).toMatch(/sh-cur sov[^]*300/);
    expect(html).toMatch(/sh-cur war[^]*340/);
    for (const tab of ['premium', 'modules', 'materials', 'styles'])
      expect(html).toContain(`data-sh-tab="${tab}"`);
  });

  it('модули: цена без уже открытых, скидка, «Уже есть» вместо кнопки', () => {
    const html = shopHtml(state({ tab: 'modules' }));
    expect(html).toContain('Набор обороны');
    expect(html).toContain('−15%');
    expect(html).toContain('<s>1\u00a0500</s>');
    const owned = shopDetailHtml(state({ tab: 'modules', pick: 'module_shield_booster_v2' }));
    expect(owned).toMatch(/<button[^>]*disabled>Уже есть/);
    expect(owned).not.toContain('data-sh-buy=');
    const pack = shopDetailHtml(state({ tab: 'modules', pick: 'pack_defense_v2', view: view({ sovereigns: 1275 }) }));
    expect(pack).toContain('Уже открытые модули в цену не входят.');
    expect(pack).toContain('data-sh-buy="pack_defense_v2"');
  });

  it('не хватает ◆: кнопка называет недостачу и ведёт к Суверенам', () => {
    const html = shopDetailHtml(state({ tab: 'modules', pick: 'module_siege_platform_v2', view: view({ sovereigns: 1440 }) }));
    expect(html).toMatch(/<button[^>]*disabled>Не хватает <b class="sh-sov">60/);
    expect(html).toContain('data-sh-tab="sovereigns"');
  });

  it('по умолчанию открыт первый товар, который можно купить', () => {
    expect(shopDetailHtml(state({ tab: 'modules', view: view({ sovereigns: 1500 }) }))).toContain('data-sh-buy="pack_defense_v2"');
  });

  it('премиум: бонусы с числами из каталога, без премиума — без кнопки «Забрать»', () => {
    const html = shopHtml(state({ tab: 'premium' }));
    // ◆ из строки локали рисуется иконкой Суверенов, как на плашке хаба.
    expect(html).toContain(`<div class="sh-daily-reward"><strong>+5 ${currencyIcon('sovereigns')} каждый день</strong></div>`);
    expect(html).toContain('+1 снабжение за рекламу в день');
    expect(html).toContain('Не активен');
    expect(html).toContain('Выгоднее на 30%');
    expect(html).not.toContain('data-sh-daily');
    const running = view({
      premiumUntil: NOW + 3 * DAY,
      premiumDaily: { amount: 5, claimed: false },
    });
    const on = shopHtml(state({ tab: 'premium', view: running }));
    expect(on).toContain('Активен · ещё 3 дня');
    expect(on).toContain('data-sh-daily');
    expect(on).toContain(`data-sh-daily>Забрать +5 ${currencyIcon('sovereigns')}</button></div>`);
    const claimed = shopHtml(state({ tab: 'premium', view: { ...running, premiumDaily: { amount: 5, claimed: true } } }));
    expect(claimed).toContain('data-sh-daily disabled');
    expect(claimed).toContain(`<strong>+5 ${currencyIcon('sovereigns')} каждый день</strong>`);
    expect(shopDetailHtml(state({ tab: 'premium', view: running }))).toContain(
      'Срок прибавится к текущему.',
    );
  });

  it('материалы: снабжение за рекламу с остатком дня и доля рецепта', () => {
    const html = shopHtml(state({ tab: 'materials' }));
    expect(html).toContain('Осталось сегодня: 1 из 2');
    const detail = shopDetailHtml(state({ tab: 'materials', pick: 'materials_ferroalloys' }));
    expect(detail).toContain('Закрывает рецепт');
    expect(detail).toContain('art-material');
    expect(detail).toMatch(/Осадная платформа[^]*75%/);
  });

  it('гость видит вход вместо полок', () => {
    const html = shopHtml(state({ guest: true, view: null }));
    expect(html).toContain('data-sh-sign-in');
    expect(html).not.toContain('sh-grid');
  });
});

describe('магазин — «Стили»: стили базы корпорации (CORP-14)', () => {
  const styles = (over: Partial<ShopState> = {}): ShopState =>
    state({ tab: 'styles', view: view({ sovereigns: 3000 }), corpStyle: corp(true), ...over });

  it('полка: стиль с ценой и завершённым штабом, вкладка подписана', () => {
    const html = shopHtml(styles());
    expect(html).toContain('data-sh-tab="styles"');
    expect(html).toContain('Стили');
    expect(html).toContain('Имперская готика');
    expect(html).toContain('Хайтек');
    expect(html).toContain('Стиль базы корпорации');
    expect(html).toMatch(/data-sh-pick="corp_style_high_tech_v2"[^]*?sh-sov">2\s500/);
    expect(html).toContain(`href="${corpArt('headquarters', 5, 'high_tech')!.src}"`);
    expect(html).not.toContain(`<img src="${corpArt('headquarters', 5, 'high_tech')!.src}"`);
    // Чужие полки стили не показывают.
    expect(shopHtml(styles({ tab: 'modules' }))).not.toContain('corp_style_');
  });

  it('глава покупает за свои ◆: «Купить», а без денег — недостача', () => {
    const detail = shopDetailHtml(styles({ pick: 'corp_style_high_tech_v2' }));
    expect(detail).toContain('data-sh-buy="corp_style_high_tech_v2"');
    expect(detail).toContain('Стиль принадлежит корпорации и остаётся при смене главы.');
    // В описании — все здания базы в этом стиле.
    expect(detail.match(/class="spr"/g)).toHaveLength(7);
    for (const id of CORP_ART_BUILDINGS) {
      const art = corpArt(id, id === 'headquarters' ? 5 : 3, 'high_tech')!;
      expect(detail).toContain(`href="${art.src}"`);
      if (art.frame) {
        const f = art.frame;
        expect(detail).toContain(`viewBox="${f.sx} ${f.sy} ${f.sw} ${f.sh}"`);
        expect(detail).not.toContain(`<img src="${art.src}"`);
      }
    }
    const poor = shopDetailHtml(styles({ view: view(), pick: 'corp_style_high_tech_v2' }));
    expect(poor).toMatch(/<button[^>]*disabled>Не хватает <b class="sh-sov">2\s200/);
    expect(poor).not.toContain('data-sh-buy=');
  });

  it('стиль у корпорации: глава применяет, применённый — без кнопки, цены нет', () => {
    const owned = styles({ corpStyle: corp(true, ['high_tech']), pick: 'corp_style_high_tech_v2' });
    expect(shopDetailHtml(owned)).toContain('data-sh-apply="high_tech"');
    expect(shopHtml(owned)).toMatch(/data-sh-pick="corp_style_high_tech_v2"[^]*?Есть у корпорации/);
    const applied = styles({
      corpStyle: corp(true, ['high_tech'], 'high_tech'),
      pick: 'corp_style_high_tech_v2',
    });
    expect(shopDetailHtml(applied)).toMatch(/<button[^>]*disabled>Применён/);
    expect(shopHtml(applied)).toMatch(/data-sh-pick="corp_style_high_tech_v2"[^]*?Применён/);
  });

  it('не глава, без корпорации, без ответа о ней: кнопка погашена и говорит почему', () => {
    const reason = (corpStyle: ShopState['corpStyle']): string =>
      shopDetailHtml(styles({ corpStyle, pick: 'corp_style_imperial_gothic_v2' }));
    expect(reason(corp(false))).toMatch(/<button[^>]*disabled>Покупает глава корпорации/);
    expect(reason(corp(false, ['imperial_gothic']))).toMatch(
      /<button[^>]*disabled>Есть у корпорации/,
    );
    expect(reason(null)).toMatch(/<button[^>]*disabled>Нужна корпорация/);
    expect(reason(undefined)).toMatch(/<button[^>]*disabled>Корпорация не отвечает/);
    for (const c of [corp(false), null, undefined]) {
      expect(reason(c)).not.toContain('data-sh-buy=');
      expect(reason(c)).not.toContain('data-sh-apply=');
    }
  });

  it('вкладка «Корпорация» открывает стиль по его id, а не по id товара', () => {
    const detail = shopDetailHtml(styles({ pick: 'high_tech' }));
    expect(detail).toContain('<h3 id="sh-dt-title">Хайтек</h3>');
    expect(detail).toContain('data-sh-buy="corp_style_high_tech_v2"');
  });

  it('фон базы рядом со стилями: панорама без зданий, покупка и применение тем же путём (CORP-15)', () => {
    const html = shopHtml(styles());
    expect(html).toContain('Туманность');
    expect(html).toContain('Фон базы корпорации');
    expect(html).toMatch(/data-sh-pick="corp_backdrop_nebula_v2"[^]*?sh-sov">1\s500/);
    expect(html).toContain('<image data-corp-backdrop="nebula"');
    const detail = shopDetailHtml(styles({ pick: 'nebula' }));
    expect(detail).toContain('data-sh-buy="corp_backdrop_nebula_v2"');
    expect(detail).toContain('Фон принадлежит корпорации');
    const owned = shopDetailHtml(
      styles({ corpStyle: corp(true, ['nebula']), pick: 'corp_backdrop_nebula_v2' }),
    );
    expect(owned).toContain('data-sh-apply="nebula"');
  });
});

// --- wiring ---------------------------------------------------------------------------

type Fake = HTMLElement & { fire: (dataset: Record<string, string>, disabled?: boolean) => void };

/** Node has no DOM: the tab paints innerHTML and delegates clicks — that is the whole contract. */
function fakeEl(): Fake {
  let handler: ((ev: unknown) => void) | null = null;
  const classes = new Set<string>();
  const el = {
    innerHTML: '',
    classList: {
      toggle: (c: string, on: boolean) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c: string) => classes.has(c),
    },
    addEventListener: (_type: string, h: (ev: unknown) => void) => {
      handler = h;
    },
    fire: (dataset: Record<string, string>, disabled = false) =>
      handler?.({ target: { closest: () => ({ dataset, disabled }) } }),
  };
  return el as unknown as Fake;
}

const response = (value: unknown) => ({ ok: true, json: async () => value });
type FakeHost = Omit<ShopHost, 'root' | 'sheet'> & { root(): Fake; sheet(): Fake };

function hostOf(over: Partial<ShopHost> = {}): FakeHost {
  const root = fakeEl();
  const sheet = fakeEl();
  let id = 0;
  return {
    root: () => root,
    sheet: () => sheet,
    narrow: () => false,
    authorizedBase: async () => ({ base: 'https://srv', token: 'tok' }),
    canSignIn: () => true,
    signIn: () => {},
    warrants: () => 0,
    now: () => NOW,
    accountChanged: () => {},
    requestId: () => `intent-${++id}`,
    ...over,
  } as FakeHost;
}

type Post = { path: string; body: Record<string, unknown> };

/** `corpOf` answers `/meta-economy/corp-style` from the commands sent so far. */
function server(
  current: () => MetaEconomyView = () => view(),
  corpOf: (posts: readonly Post[]) => unknown = () => ({ corp: null }),
) {
  const posts: Post[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: { body?: string }) => {
      const path = url.replace('https://srv', '');
      if (init?.body) {
        posts.push({ path, body: JSON.parse(init.body) as Record<string, unknown> });
        return response({ ok: true, receipt: { id: 'r' } });
      }
      if (path === '/meta-economy/corp-style') return response(corpOf(posts));
      return response(path === '/commerce/offers' ? { offers: OFFERS } : current());
    }),
  );
  return posts;
}

describe('магазин — вкладка', () => {
  it('shows a settled match purchase before an older wallet read finishes', async () => {
    const auth = { base: 'https://host', login: 'Pilot', token: 'tok' };
    const wallet = createSovereignWallet(() => auth, () => {});
    setSpeedupAuth(async () => auth, wallet.settled);
    let finishRead: ((res: Response) => void) | undefined;
    vi.stubGlobal('fetch', async (url: string) => {
      if (url.endsWith('/wallet')) return new Promise<Response>(resolve => { finishRead = resolve; });
      expect(url).toContain('/matches/m1/resources');
      return { ...response({ ok: true, sovereigns: 1, balance: 1250 }), status: 200 };
    });
    const old = wallet.refresh();
    const stored = new Map([['void.speedup.pending:m1', JSON.stringify({
      path: 'resources', requestId: 'old-order', body: { resource: 'metal', hours: 4 }, hours: 4,
    })]]);
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
    resumeMatchPurchases();
    await vi.waitFor(() => expect(wallet.value()).toBe(1250));
    finishRead!(Response.json({ balance: 1251 }));
    await old;
    expect(wallet.value()).toBe(1250);
  });

  it.each([true, false])('фиатный товар не открывает шторку и не отправляет покупку (narrow=%s)', async (narrow) => {
    const posts = server();
    const host = hostOf({ narrow: () => narrow });
    const shop = initShop(host);
    // Also covers an old deep link asking for a paid pack before the account loads.
    shop.show('sovereigns', 'sovereigns_100');
    await shop.refresh();
    host.root().fire({ shPick: 'sovereigns_100' });
    host.root().fire({ shBuy: 'sovereigns_100' });
    host.root().fire({ shBuyDo: 'sovereigns_100' });
    expect(shop.isOpen()).toBe(false);
    expect(host.sheet().innerHTML).toBe('');
    expect(host.root().innerHTML).toContain('Покупки за реальные деньги временно недоступны.');
    expect(posts).toEqual([]);
    expect(host.root().innerHTML).toContain('<b>300</b>');
  });

  it('гость: в сеть не ходит, кошелёк хаба узнаёт, что баланса нет', async () => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const seen: unknown[] = [];
    const signIn = vi.fn();
    const host = hostOf({
      authorizedBase: async () => null,
      signIn,
      accountChanged: (v) => seen.push(v),
    });
    const shop = initShop(host);
    await shop.refresh();
    expect(fetcher).not.toHaveBeenCalled();
    expect(host.root().innerHTML).toContain('<b>…</b>');
    expect(seen).toEqual([null]);
    host.root().fire({ shSignIn: '' });
    expect(signIn).toHaveBeenCalledOnce();
  });

  it('покупка в два нажатия: подтверждение, затем команда, текст успеха и перечитка', async () => {
    const posts = server(() => view({ sovereigns: 1500 }));
    const changed = vi.fn(async () => {});
    const seen: Array<MetaEconomyView | null> = [];
    const host = hostOf({ changed, accountChanged: (v) => seen.push(v) });
    const shop = initShop(host);
    shop.show('modules');
    await shop.refresh();
    expect(host.root().innerHTML).toContain('<b>1\u00a0500</b>');
    expect(seen.at(-1)?.sovereigns).toBe(1500);
    host.root().fire({ shBuy: 'module_targeting_array_v2' });
    expect(posts).toEqual([]);
    expect(host.root().innerHTML).toContain(`Списать 1\u00a0500 ${currencyIcon('sovereigns')} за «Система наведения»?`);
    host.root().fire({ shBuyDo: 'module_targeting_array_v2' });
    await vi.waitFor(() => expect(host.root().innerHTML).toContain('Модули в Арсенале.'));
    expect(posts).toEqual([
      {
        path: '/meta-economy/store/buy',
        body: { offerId: 'module_targeting_array_v2', requestId: 'intent-1' },
      },
    ]);
    expect(changed).toHaveBeenCalledOnce();
  });

  it('без подтверждения и без денег команда не уходит', async () => {
    const posts = server(() => view({ sovereigns: 1275 }));
    const host = hostOf();
    const shop = initShop(host);
    shop.show('modules');
    await shop.refresh();
    host.root().fire({ shBuyDo: 'pack_defense_v2' });
    host.root().fire({ shBuy: 'module_siege_platform_v2' });
    host.root().fire({ shBuyDo: 'module_siege_platform_v2' });
    await Promise.resolve();
    expect(posts).toEqual([]);
  });

  it('ежедневные ◆ премиума забираются одной командой', async () => {
    const posts = server(() =>
      view({ premiumUntil: NOW + DAY, premiumDaily: { amount: 5, claimed: false } }),
    );
    const host = hostOf();
    const shop = initShop(host);
    shop.show('premium');
    await shop.refresh();
    host.root().fire({ shDaily: '' });
    await vi.waitFor(() => expect(host.root().innerHTML).toContain('Суверены зачислены.'));
    // Итог — под кнопкой «Забрать», а не в карточке выбранного срока.
    const html = host.root().innerHTML;
    const box = html.slice(html.indexOf('<section class="sh-prem">'), html.indexOf('</section>'));
    expect(box).toContain('Суверены зачислены.');
    expect(html.slice(html.indexOf('<aside'))).not.toContain('Суверены зачислены.');
    expect(posts).toEqual([
      { path: '/meta-economy/premium/daily', body: { requestId: 'intent-1' } },
    ]);
  });

  it('стиль базы: глава покупает в два нажатия, затем применяет купленный (CORP-14)', async () => {
    const sent = (posts: readonly Post[], path: string): boolean =>
      posts.some((p) => p.path === path);
    const posts = server(
      () => view({ sovereigns: 3000 }),
      (done) => ({
        corp: corp(
          true,
          sent(done, '/meta-economy/corp-style/buy') ? ['imperial_gothic'] : [],
          sent(done, '/meta-economy/corp-style/apply') ? 'imperial_gothic' : 'standard',
        ),
      }),
    );
    const host = hostOf();
    const shop = initShop(host);
    // Так магазин открывает вкладка «Корпорация»: по id стиля.
    shop.show('styles', 'imperial_gothic');
    await shop.refresh();
    host.root().fire({ shBuy: 'corp_style_imperial_gothic_v2' });
    expect(posts).toEqual([]);
    expect(host.root().innerHTML).toContain(`Списать 2\u00a0500 ${currencyIcon('sovereigns')} за «Имперская готика»?`);
    host.root().fire({ shBuyDo: 'corp_style_imperial_gothic_v2' });
    await vi.waitFor(() => expect(host.root().innerHTML).toContain('Стиль куплен.'));
    expect(host.root().innerHTML).toContain('data-sh-apply="imperial_gothic"');
    host.root().fire({ shApply: 'imperial_gothic' });
    await vi.waitFor(() => expect(host.root().innerHTML).toContain('Стиль применён.'));
    expect(host.root().innerHTML).toMatch(/<button[^>]*disabled>Применён/);
    expect(posts).toEqual([
      {
        path: '/meta-economy/corp-style/buy',
        body: { offerId: 'corp_style_imperial_gothic_v2', requestId: 'intent-1' },
      },
      {
        path: '/meta-economy/corp-style/apply',
        body: { styleId: 'imperial_gothic', requestId: 'intent-2' },
      },
    ]);
  });

  it('стиль базы: не глава не покупает и не применяет — команды не уходят', async () => {
    const posts = server(
      () => view({ sovereigns: 3000 }),
      () => ({ corp: corp(false, ['high_tech']) }),
    );
    const host = hostOf();
    const shop = initShop(host);
    shop.show('styles');
    await shop.refresh();
    host.root().fire({ shBuy: 'corp_style_imperial_gothic_v2' });
    host.root().fire({ shBuyDo: 'corp_style_imperial_gothic_v2' });
    host.root().fire({ shApply: 'high_tech' });
    await Promise.resolve();
    expect(posts).toEqual([]);
    expect(host.root().innerHTML).not.toContain('sh-confirm');
  });

  it('стиль базы: сбой корпораций гасит кнопку стиля, но не прячет магазин', async () => {
    server(
      () => view({ sovereigns: 600 }),
      () => ({ ok: false, error: 'E_CORPORATIONS_UNAVAILABLE' }),
    );
    const host = hostOf();
    const shop = initShop(host);
    shop.show('styles', 'high_tech');
    await shop.refresh();
    expect(host.root().innerHTML).toContain('<b>600</b>');
    expect(host.root().innerHTML).toMatch(/<button[^>]*disabled>Корпорация не отвечает/);
  });

  it('телефон: товар из Арсенала ждёт загрузки и открывается шторкой', async () => {
    server(() => view({ sovereigns: 1500 }));
    const host = hostOf({ narrow: () => true });
    const shop = initShop(host);
    shop.show('modules', 'module_targeting_array_v2');
    expect(shop.isOpen()).toBe(false);
    await shop.refresh();
    expect(shop.isOpen()).toBe(true);
    expect(host.sheet().innerHTML).toContain('data-sh-buy="module_targeting_array_v2"');
    host.sheet().fire({ shClose: '' });
    expect(shop.isOpen()).toBe(false);
    expect(host.sheet().innerHTML).toBe('');
  });
});

it('shows the paid match-host end date on its shelf and sheet without a purchase or confirmation button', () => {
  const expiry = NOW + 30 * DAY;
  const offer: MetaStoreOfferView = { id: 'match_host_30', addon: 'matchHost', addonUntil: expiry,
    category: 'premium', price: 2000, premiumDays: 30, bought: 1, blocked: 'owned' };
  const shop = state({ view: view({ store: [offer] }), tab: 'premium', pick: offer.id, wide: false, confirm: true });
  const date = new Date(expiry).toLocaleString('ru', { dateStyle: 'medium', timeStyle: 'short' });
  expect(shopHtml(shop)).toContain(date);
  expect(shopDetailHtml(shop)).toContain(date);
  expect(shopDetailHtml(shop)).not.toContain('data-sh-buy');
});
