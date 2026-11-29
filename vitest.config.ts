import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Локали подключаются один раз на файл тестов: клиентские модули берут рантайм
    // из `core.ts` (пустого до регистрации — LOC-6), а тест ждёт от `t()` текст.
    setupFiles: ['./localization/vitest.setup.ts', './packages/server/src/testDatabase.setup.ts'],
    include: [
      'packages/**/src/**/*.test.ts',
      'game-client/src/**/*.test.ts',
      // Общий рантайм локализации живёт рядом с текстами, вне packages/ и game-client/.
      'localization/**/*.test.ts',
      // Шипнутый каталог для браузерных потребителей — та же схема, что у локализации:
      // модуль общий на прототип и клиент, поэтому живёт рядом с данными (data/bundle.ts).
      'data/**/*.test.ts',
      // Общие решения обоих клиентов — та же схема, что у локализации (decisions/README.md).
      'decisions/**/*.test.ts',
      // Слой хоста рядом с точкой входа сервера (почтовый адаптер обоих хостов).
      'scripts/**/*.test.ts',
      // Скрипты CI (SEC-19). До сих пор их не покрывал ни один тест, хотя ошибка в них
      // тихая по своей природе: шаг под `continue-on-error` падает, гейт зелёный, а
      // сертифицирует он ничего — ровно так и потерялась загрузка находок trivy-deps.
      '.github/scripts/**/*.test.mjs',
      // Скрипты эксплуатации (OPS-1). Механизм обновления прода переехал из heredoc
      // установщика в `deploy/update.sh` — файл репозитория можно наконец проверить.
      'deploy/**/*.test.mjs',
      // Отчёты по журналам плейтеста (PTM-0.1): чистые хелперы рядом со скриптом отчёта.
      'game-client/*.test.mjs',
      // Маршруты схемы `app://` ПК-обёртки (Electron): чистая функция без Electron.
      'desktop/*.test.mjs',
      // Правки сгенерированного Android-проекта APK (системные панели): чистые функции.
      'mobile/*.test.mjs',
    ],
    coverage: {
      provider: 'v8',
      include: ['packages/*/src/**/*.ts'],
      exclude: ['**/*.test.ts', '**/index.ts'],
    },
  },
});
