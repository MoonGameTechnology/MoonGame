import { describe, expect, it } from 'vitest';
import { t } from '../../localization/runtime';
import { READY } from '../../decisions/orderGate';
import { blockedWhyText, gatedOrder, toggleWingMore, wingOrdersHtml, type WingOrder } from './wingOrders';

const order = (act: string, on?: boolean): WingOrder => ({
  act,
  arg: 'sq:1',
  icon: 'crosshair',
  glyph: '✳',
  label: act,
  ...(on === undefined ? {} : { on }),
});

/** Классы плитки с приказом `act`. */
const cls = (html: string, act: string): string =>
  new RegExp(`class="([^"]*)" data-act="${act}"`).exec(html)?.[1] ?? '';

describe('приказы эскадры плитками', () => {
  it('без приказов ряда нет', () => {
    expect(wingOrdersHtml([], 'sq:1')).toBe('');
  });

  it('плитка — значок над подписью, как у ряда команд флота; шлёт тот же data-act', () => {
    const html = wingOrdersHtml([order('wingstrike')], 'sq:1');
    expect(html).toContain('data-act="wingstrike" data-arg="sq:1"');
    expect(html).toContain('<span class="ci" aria-hidden="true">');
    expect(html).toContain('<span class="cl">wingstrike</span>');
    expect(html).toContain(`<b>${t('fleet.console.orders')}</b>`);
    expect(html).not.toContain('data-act="wingmore"');
  });

  it('больше трёх — «Ещё», лишние помечены; «Ещё» раскрывает ряд и закрывает его', () => {
    const four = ['wingstrike', 'wingpatrol', 'wingsplit', 'wingmerge'].map((a) => order(a));
    const html = wingOrdersHtml(four, 'sq:1');
    expect(cls(html, 'wingpatrol')).toBe('btn-second');
    expect(cls(html, 'wingsplit')).toBe('btn-second extra');
    expect(html).toContain('data-act="wingmore" data-arg="sq:1"');
    expect(html).not.toContain('wing-orders open');
    toggleWingMore('sq:1');
    expect(wingOrdersHtml(four, 'sq:1')).toContain('wing-orders open');
    // Раскрыт ряд ЭТОЙ эскадры: у соседки он свёрнут.
    expect(wingOrdersHtml(four, 'sq:2')).not.toContain('wing-orders open');
    toggleWingMore('sq:1');
    expect(wingOrdersHtml(four, 'sq:1')).not.toContain('wing-orders open');
  });

  it('переключатель горит и говорит своё состояние', () => {
    const html = wingOrdersHtml([order('wingkeep', true)], 'st:1');
    expect(cls(html, 'wingkeep')).toBe('btn-second on');
    expect(html).toContain('aria-pressed="true"');
  });
});

/** Узел кнопки без браузера: атрибуты разметки плитки, прочитанные как у DOM. */
function fakeButton(html: string, act: string): HTMLElement {
  const tag = new RegExp(`<button[^>]*data-act="${act}"[^>]*>`).exec(html)?.[0] ?? '';
  const attr = (name: string): string | null => {
    const m = new RegExp(` ${name}="([^"]*)"`).exec(tag);
    return m ? m[1]!.replace(/&quot;/g, '"') : null;
  };
  return {
    getAttribute: attr,
    dataset: { why: attr('data-why') ?? undefined, whyVars: attr('data-why-vars') ?? undefined },
  } as unknown as HTMLElement;
}

describe('помеченные приказы (orderGate, заказ владельца 2026-11-26)', () => {
  it('ворота: скрыт — плитки нет, готов — обычная плитка', () => {
    expect(gatedOrder('strike', 'wingstrike', 'sq:1', null)).toBeNull();
    const ready = gatedOrder('strike', 'wingstrike', 'sq:1', READY)!;
    expect(ready.why).toBeUndefined();
    expect(wingOrdersHtml([ready], 'sq:1')).not.toContain('aria-disabled');
  });

  it('заблокирован: плитка видна, помечена и нажимается — нажатие называет причину', () => {
    const gate = { key: 'order.why.no-room', vars: { need: 6, free: 4 } };
    const html = wingOrdersHtml([gatedOrder('load', 'sqload', 'sq:1', gate)], 'sq:1');
    expect(cls(html, 'sqload')).toContain('gated');
    expect(html).toContain('aria-disabled="true" data-why="order.why.no-room"');
    // Не `disabled`: тот проглотил бы нажатие, а на телефоне подсказки мыши нет.
    expect(html).not.toMatch(/ disabled[ >]/);
    const reason = t('order.why.no-room', { need: 6, free: 4 });
    expect(html).toContain(`title="${t('cmd.wing.load')} — ${reason}"`);
    expect(blockedWhyText(fakeButton(html, 'sqload'))).toBe(reason);
  });

  it('готовая плитка причины не даёт — нажатие идёт приказом', () => {
    const html = wingOrdersHtml([gatedOrder('strike', 'wingstrike', 'sq:1', READY)], 'sq:1');
    expect(blockedWhyText(fakeButton(html, 'wingstrike'))).toBeNull();
  });

  it('готовые раньше помеченных: на свёрнутом листе видны рабочие приказы', () => {
    const html = wingOrdersHtml(
      [
        gatedOrder('strike', 'wingstrike', 'sq:1', { key: 'order.why.base-battle' }),
        gatedOrder('relocate', 'wingrelocate', 'sq:1', { key: 'order.why.no-base' }),
        gatedOrder('split', 'wingsplit', 'sq:1', READY),
        gatedOrder('merge', 'wingmerge', 'sq:1', READY),
      ],
      'sq:1',
    );
    const at = (act: string) => html.indexOf(`data-act="${act}"`);
    expect(at('wingsplit')).toBeLessThan(at('wingstrike'));
    expect(at('wingmerge')).toBeLessThan(at('wingstrike'));
    // Первые две (видимые) — готовые; помеченные ушли под «Ещё».
    expect(cls(html, 'wingsplit')).not.toContain('extra');
    expect(cls(html, 'wingstrike')).toContain('extra');
  });
});
