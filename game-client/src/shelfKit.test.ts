import { beforeAll, describe, expect, it } from 'vitest';
import { setLocale } from '../../localization/runtime';
import { defaultMarketUi, metaMarketHtml } from './metaMarketScreen';
import { arsenalHtml, starterPreview } from './arsenalScreen';
import { shelfTileHtml } from './shelfKit';

// Дизайн-система витрин: «Арсенал» и «Аукцион» собраны из одних блоков (заказ владельца
// 2026-11-27). Тест держит, что ни один экран не завёл свою шапку, поиск, плитку или док.
beforeAll(() => setLocale('ru'));

const auction = (tab: typeof defaultMarketUi.tab) =>
  metaMarketHtml({ balance: 10, feeRate: 0.08, listings: [] }, [], false, { ...defaultMarketUi, tab });
const arsenal = arsenalHtml({
  items: starterPreview(),
  view: { catalogVersion: 'v', materials: [], recipes: [], seasons: [] },
  guest: false,
  canSignIn: true,
  busy: false,
  tab: 'modules',
  module: 'tractor_beam',
  hull: 'cruiser',
  confirm: null,
  status: null,
  notice: null,
  wide: false,
} as never);

describe('витрины хаба — одна дизайн-система', () => {
  it('шапка, поиск, сетка и ряд разделов — одни и те же блоки', () => {
    for (const html of [arsenal, auction('buy')]) {
      expect(html.startsWith('<div class="ar-head"><h2><small>')).toBe(true);
      expect(html).toContain('<label class="ar-search">');
      expect(html).toContain('<div class="ar-grid">');
      expect(html).toContain('<nav class="ar-cats"');
      expect(html).toContain('class="ar-tile');
    }
  });

  it('у аукциона нет своих плиток и дока прежнего вида', () => {
    for (const tab of ['buy', 'bids', 'sell', 'mine'] as const)
      expect(auction(tab)).not.toMatch(/mm-(head|tabs|cats|dock|tiles?|orb|stock|ic|primary|ghost)\b/);
  });

  it('«Мои» без ряда разделов: ставки и заказы по разделам не делятся', () => {
    expect(auction('mine')).not.toContain('ar-cats');
    expect(auction('sell')).toContain('ar-cats');
  });

  it('плитка: число в углу только больше нуля, пунктир — когда предмета нет', () => {
    expect(shelfTileHtml({ art: 'x', name: 'A', n: 0, miss: true })).toBe(
      '<button type="button" class="ar-tile miss"><span class="ar-art" aria-hidden="true">x</span><span class="ar-nm">A</span></button>',
    );
    expect(shelfTileHtml({ tag: 'div', art: 'x', name: 'A', n: 3 })).toContain('<b class="ar-n">3</b>');
  });
});
