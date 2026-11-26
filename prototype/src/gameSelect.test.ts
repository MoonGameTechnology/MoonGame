import { describe, expect, it } from 'vitest';
import { gameCss } from '../gameSheets.mjs';

/** z-index правила с этим селектором в собранных листах игры. */
function layerOf(css: string, selector: string): number {
  const escaped = selector.replace(/[\\^$.*+?()[\]{}|#-]/g, '\\$&');
  const at = css.search(new RegExp(`(^|[}\\s,])${escaped}\\s*\\{`));
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(css.indexOf('{', at), css.indexOf('}', at));
  return Number(/z-index:\s*(\d+)/.exec(body)?.[1]);
}

describe('игровой выпадающий список поверх окон', () => {
  const css = gameCss();

  it('список и его подложка выше любого окна, где бывает поле со списком', () => {
    // Телефон владельца (2026-11-26): список языков вставал под окно настроек — не сменить.
    const pop = layerOf(css, '.gsel-pop');
    const scrim = layerOf(css, '.gsel-scrim');
    expect(pop).toBeGreaterThan(scrim);
    for (const window of ['#settings', '#corp', '.mm-scrim', '#sandbox', '#testmode', '#setup', '#maploading'])
      expect(scrim, window).toBeGreaterThan(layerOf(css, window));
  });
});
