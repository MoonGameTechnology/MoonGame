// Builds the game client (self-contained HTML) and stages it as the Capacitor web
// root (mobile/www/index.html). Paths are relative to this file, so it works
// regardless of the current working directory.
//
//   node sync-www.mjs           # dev client (dist/void-dominion.html) — default
//   node sync-www.mjs player    # player client (dist/void-dominion-player.html)
import { execSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, copyFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { withApkSplash } from '../game-client/startupScreens.mjs';
import { withPageCsp } from './page-csp.mjs';

const profile = process.argv[2] ?? 'dev';
if (profile !== 'dev' && profile !== 'player' && profile !== 'rustore') {
  console.error(`sync-www: unknown profile "${profile}" — use "dev" (default) "player" or "rustore"`);
  process.exit(1);
}
const htmlName = profile === 'rustore' ? 'void-dominion-rustore.html' : profile === 'player' ? 'void-dominion-player.html' : 'void-dominion.html';

const root = fileURLToPath(new URL('../', import.meta.url));
const src = fileURLToPath(new URL(`../game-client/dist/${htmlName}`, import.meta.url));
const wwwDir = fileURLToPath(new URL('./www/', import.meta.url));
const dest = fileURLToPath(new URL('./www/index.html', import.meta.url));

execSync('node game-client/build.mjs', { cwd: root, stdio: 'inherit' });
if (profile === 'rustore') rmSync(wwwDir, { recursive: true, force: true });
mkdirSync(wwwDir, { recursive: true });
// WebView gives local files no headers: the page carries its CSP itself (page-csp.mjs).
writeFileSync(dest, withPageCsp(withApkSplash(readFileSync(src, 'utf8'))));
// The solo sim worker the page starts from a file next to it (game-client/build.mjs).
const distDir = fileURLToPath(new URL('../game-client/dist/', import.meta.url));
for (const name of readdirSync(distDir).filter((n) => /^sim-worker-[0-9a-f]+\.js$/.test(n))) {
  copyFileSync(distDir + name, wwwDir + name);
}
console.log(`staged mobile/www/index.html from the game client build (${profile} client)`);
