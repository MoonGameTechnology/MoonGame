/** Static guard that the asynchronous platform bootstrap does not replace the
 * English first-run locale before importing the game. */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';

const SRC = readFileSync(new URL('../bootstrap.ts', import.meta.url), 'utf8');

/** The client is imported only after the platform initializes. */
const CHAIN_MAIN = ".then(() => import('./main'))";

describe('язык первого запуска не зависит от подсказки платформы', () => {
  it('игра запускается после инициализации площадки', () => {
    expect(SRC.indexOf(CHAIN_MAIN)).toBeGreaterThan(-1);
  });

  it('bootstrap не выбирает язык по SDK или браузерной подсказке', () => {
    expect(SRC).not.toContain('platformLocale(platform.language)');
    expect(SRC).not.toMatch(/suggestLocale\(/);
  });

  it('renders the startup labels through the active persisted locale', () => {
    const body = /function labelStaticDom\(\): void \{([\s\S]*?)\n\}/.exec(SRC)?.[1] ?? '';
    expect(body).toContain('localizeStaticDom()');
    expect(body).toContain("getElementById('clang')");
  });
});
