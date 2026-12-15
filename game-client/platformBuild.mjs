// Separate locale assets for the served browser build.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const here = (rel) => fileURLToPath(new URL(rel, import.meta.url));

export const oneLocale = {
  name: 'one-locale',
  setup(b) {
    b.onResolve({ filter: /\/localization\/runtime(\.ts)?$/ }, () => ({
      path: here('../localization/core.ts'),
    }));
  },
};

export const localeAssetPath = (id) => `assets/locale-${id}.json`;

/**
 * Файлы языков для архива: по одному на язык, каждый — `bakedLocale(id)`, то есть язык
 * поверх русского источника. Фолбэк запечён, поэтому игроку хватает ОДНОГО файла.
 *
 * Тексты лежат в TypeScript, а сборка — обычный Node-скрипт: модуль локалей сначала
 * собирается esbuild'ом в ESM и уже потом импортируется. JSON, а не JS: это данные,
 * их не исполняют, и кириллица в них остаётся UTF-8, а не `\uXXXX` (в бандле каждая
 * русская буква весит 6 байт вместо двух).
 */
export async function platformLocaleFiles() {
  const res = await build({
    stdin: {
      contents: "export { bakedLocale } from './bundles';\nexport { LOCALE_IDS } from './index';\n",
      resolveDir: here('../localization'),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    write: false,
  });
  const code = Buffer.from(res.outputFiles[0].text).toString('base64');
  const { bakedLocale, LOCALE_IDS } = await import(`data:text/javascript;base64,${code}`);
  return LOCALE_IDS.map((id) => ({
    id,
    path: localeAssetPath(id),
    contents: JSON.stringify(bakedLocale(id)),
  }));
}
