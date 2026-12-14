/** Static checks for the locale applied before the game starts. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../bootstrap.ts', import.meta.url), 'utf8');

/** The client is imported only after the platform initializes. */
const CHAIN_MAIN = ".then(() => import('./main'))";

describe('язык первого запуска в bootstrap', () => {
  it('игра запускается после инициализации площадки', () => {
    expect(SRC.indexOf(CHAIN_MAIN)).toBeGreaterThan(-1);
  });

  it('передаёт язык браузера только веб-сборке на playaverion.com до отрисовки подписей', () => {
    const hint = SRC.indexOf('if (preferred) suggestLocale(preferred);');
    const labels = SRC.indexOf('if (!__SECTOR_ZERO_ONLY__ && !webLocales) labelStaticDom();');
    expect(hint).toBeGreaterThan(-1);
    expect(labels).toBeGreaterThan(hint);
    const webLabels = SRC.indexOf('loadActiveLocale().then(revealBoot)');
    expect(webLabels).toBeGreaterThan(hint);
    expect(webLabels).toBeLessThan(SRC.indexOf(CHAIN_MAIN));
    const beforeHint = SRC.slice(0, hint);
    expect(beforeHint).toMatch(
      /if \(__PLAYER_BUILD__ && !__SECTOR_ZERO_ONLY__ && location\.origin === 'https:\/\/playaverion\.com'\) \{[^{}]*navigator\.languages[^{}]*\.find\(isLocaleId\);\s*$/,
    );
    expect(SRC).not.toContain('platformLocale(platform.language)');
  });

  it('renders startup labels in the selected locale', () => {
    const body = /function labelStaticDom\(\): void \{([\s\S]*?)\n\}/.exec(SRC)?.[1] ?? '';
    expect(body).toContain('localizeStaticDom()');
    expect(body).toContain("getElementById('clang')");
  });
});
