import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { stripDevMarkup } from './buildStrip.mjs';

const BUILD = readFileSync(new URL('./build.mjs', import.meta.url), 'utf8');

it('removes development markup while preserving adjacent controls', () => {
  expect(stripDevMarkup('<a></a><!--dev-only--><b></b><!--/dev-only--><p></p>')).toBe('<a></a><p></p>');
});

it('ships the same Galactic War entry points without a campaign build', () => {
  expect(BUILD).toContain('id="hub-solo"');
  expect(BUILD).not.toMatch(/hub-sector-zero|campaign-only|sector-zero\.css|dist\/yandex/);
  expect(BUILD).toContain('const playerHtml = stripDevMarkup(page(gameJs))');
  expect(BUILD).toContain('const servedPlayerHtml = stripDevMarkup(page(servedGame.js');
  expect(existsSync(new URL('./src/sectorZeroShell.ts', import.meta.url))).toBe(false);
});
