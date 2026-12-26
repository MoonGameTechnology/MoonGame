// Сборка бандла прото-сервера — ОДНА конфигурация на два сценария.
//
// Раньше эта сборка жила внутри netserver.mjs и выполнялась НА СТАРТЕ контейнера. Из
// этого следовало неприятное: esbuild (а с ним весь дев-тулчейн — typescript, eslint,
// vitest, prettier) обязан был присутствовать в прод-образе, потому что без него сервер
// не поднимался. У корневого package.json прод-зависимостей нет вообще — всё лежит в
// devDependencies, — так что образ вёз с собой компилятор целиком.
//
// Стало видно, когда TypeScript 7 начал поставлять НАТИВНЫЙ tsc на Go: Trivy нашёл в
// нашем прод-образе Go-CVE из @typescript/typescript-linux-x64 и заблокировал PR #489.
// Уязвимость была в компиляторе, которому в проде делать нечего.
//
// Теперь бандл печётся на этапе СБОРКИ образа, а рантайм запускает готовый файл. Сборку
// и запуск разделяет ровно этот файл: он только собирает и ничего не импортирует.
import { build } from 'esbuild';
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildRuleset } from '../packages/server/build-ruleset.mjs';

/** Куда кладём бандл. `ws`/`pg`/`fastify` остаются внешними, поэтому файл обязан лежать
 *  там, где pnpm сможет их разрешить — в packages/server/dist, не в game-client/dist. */
export const outfile = 'packages/server/dist/proto-server.mjs';

/** Параметры изолированных сборочных тестов; в рабочем сервере тестового API нет.
 * @param {{ plugins?: import('esbuild').Plugin[], serverOutfile?: string }} [options]
 */
export async function bundleNetserver({ plugins = [], serverOutfile = outfile } = {}) {
  mkdirSync('packages/server/dist', { recursive: true });
  await buildRuleset(dirname(serverOutfile));
  await build({
    entryPoints: ['game-client/netserver.ts'],
    outfile: serverOutfile,
    plugins,
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node22',
    // `ws`, `pg` и `fastify` тащат нативные/опциональные части и динамические require
    // (avvio/find-my-way/pino) — оставляем их Node на рантайм. `web-push` — CommonJS с
    // `require('crypto')` внутри: вбандленный в ESM, он роняет хост на старте («Dynamic
    // require of "crypto" is not supported», UIX-4.4; ловит productionBoot.test.mjs). Всё
    // остальное (@void/* TS-исходники и игра) вбандливается. Зеркалит packages/server/dev.mjs.
    external: ['nodemailer', 'ws', 'pg', 'fastify', 'web-push'],
  });
  await build({
    entryPoints: ['game-client/authService.ts'],
    outfile: join(dirname(serverOutfile), 'auth-service.mjs'),
    bundle: true, format: 'esm', platform: 'node', target: 'node22',
    external: ['nodemailer', 'ws', 'pg', 'fastify', 'web-push'],
  });
  // M5.3: генератор карт рисует доску в рабочем потоке; поток грузит этот файл рядом с
  // бандлом сервера (`game-client/src/layoutHost.ts`).
  await build({
    entryPoints: ['game-client/src/layoutWorker.ts'],
    outfile: join(dirname(serverOutfile), 'layout-worker.mjs'),
    bundle: true, format: 'esm', platform: 'node', target: 'node22',
  });
  await build({
    entryPoints: ['packages/server/src/rulesets/legacyMain.ts'],
    outfile: 'packages/server/dist/ruleset-legacy-bind.mjs',
    bundle: true, format: 'esm', platform: 'node', target: 'node22', external: ['pg'],
  });
  await build({
    entryPoints: ['packages/server/src/databaseAdmin.ts'],
    outfile: 'packages/server/dist/database-admin.mjs',
    bundle: true, format: 'esm', platform: 'node', target: 'node22', external: ['pg', 'fastify', 'nodemailer', 'ws', 'web-push'],
  });
  await build({
    entryPoints: ['scripts/account-erasure.ts'],
    outfile: 'packages/server/dist/account-erasure.mjs',
    bundle: true, format: 'esm', platform: 'node', target: 'node22', external: ['pg'],
  });
  await build({
    entryPoints: ['packages/server/src/corporationMain.ts'],
    outfile: 'packages/server/dist/corporation-server.mjs',
    bundle: true, format: 'esm', platform: 'node', target: 'node22',
    external: ['nodemailer', 'ws', 'pg', 'fastify', '@fastify/rate-limit', 'web-push'],
  });
  await build({
    entryPoints: ['packages/server/src/corporateMigrationMain.ts'],
    outfile: 'packages/server/dist/corporation-migrate.mjs',
    bundle: true, format: 'esm', platform: 'node', target: 'node22', external: ['pg'],
  });
  await build({
    entryPoints: ['packages/server/src/commerceMain.ts'],
    outfile: 'packages/server/dist/commerce-server.mjs',
    bundle: true, format: 'esm', platform: 'node', target: 'node22', external: ['pg', 'fastify'],
  });
  await build({
    entryPoints: ['packages/server/src/commerceMigrateMain.ts'],
    outfile: 'packages/server/dist/commerce-migrate.mjs',
    bundle: true, format: 'esm', platform: 'node', target: 'node22', external: ['pg'],
  });
  await build({
    entryPoints: ['packages/server/src/ffaInviteMain.ts'],
    outfile: 'packages/server/dist/ffa-invite.mjs',
    bundle: true, format: 'esm', platform: 'node', target: 'node22', external: ['pg'],
  });
  return serverOutfile;
}

// Запуск напрямую (`node game-client/bundle-netserver.mjs`) — собрать и выйти. Именно так
// его зовёт Dockerfile перед тем, как выкинуть devDependencies из образа.
if (import.meta.url === `file://${process.argv[1]}`) {
  await bundleNetserver();
  process.stdout.write(`bundled → ${outfile}\n`);
}
