import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { basename } from 'node:path';
import { oneLocale, platformLocaleFiles } from './platformBuild.mjs';

/**
 * Клиент для СЕРВЕРА (`dist/served/`): тот же бандл, но картинки — отдельными файлами в
 * `assets/` с хешем в имени, а не base64 внутри HTML. Однофайловый документ сервер отдаёт
 * с `no-store`, и игрок перекачивал 16 МБ арта при каждом открытии; файл с хешем в имени
 * браузер держит год (`/assets/:file` в `wsServer.ts`). Путь АБСОЛЮТНЫЙ: тот же документ
 * открывается и на `/game/<id>`, где относительный `assets/…` ушёл бы в `/game/assets/…`.
 * Поток расчёта лежит там же (`assets/sim-worker-…js`), исходника строкой документ не несёт.
 * Однофайловые сборки остаются как были: их открывают с диска и кладут в APK.
 */
export const localeFiles = await platformLocaleFiles();
export const webLocales = Object.fromEntries(localeFiles.map(({ id, contents }) => {
  const hash = createHash('sha256').update(contents).digest('hex').slice(0, 16);
  return [id, `/assets/locale-${id}-${hash}.json`];
}));

export async function buildServed(options, playerBuild, plugins) {
  const res = await build({
    ...options,
    plugins: playerBuild ? [...plugins, oneLocale] : plugins,
    define: { ...options.define, __WEB_LOCALES__: JSON.stringify(playerBuild ? webLocales : null) },
    format: playerBuild ? 'esm' : 'iife',
    splitting: playerBuild,
    chunkNames: 'assets/game-part-[hash]',
    loader: { '.webp': 'file', '.svg': 'file' },
    assetNames: 'assets/[name]-[hash]',
    entryNames: playerBuild ? 'assets/game-start-[hash]' : 'dev',
    outdir: 'game-client/dist/served',
    publicPath: '/',
  });
  if (playerBuild) {
    const entry = res.outputFiles.find(file => basename(file.path).startsWith('game-start-'));
    const js = `import("/assets/${basename(entry.path)}").catch(function(error) {
      console.error("E_CLIENT_MODULE", error);
      document.body.classList.remove("app-booting");
      document.body.classList.add("app-startup-failed");
      document.getElementById("startup-error").hidden = false;
      document.getElementById("startup-code").textContent = "E_CLIENT_MODULE";
      const retry = document.getElementById("startup-retry");
      retry.textContent = "Retry";
      retry.onclick = () => location.reload();
    });`;
    return { js, assets: res.outputFiles };
  }
  const js = res.outputFiles.find((f) => f.path.endsWith('.js'));
  const assets = res.outputFiles.filter((f) => f !== js);
  return { js: js.text, assets };
}
