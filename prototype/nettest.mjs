#!/usr/bin/env node
/* global document, getComputedStyle, window -- эти имена живут внутри page.evaluate */
/**
 * REFM-204 — сетевая партия настоящим браузером: вход, приказ, обрыв, выход.
 *
 * Зачем. Этапы распила `main.ts` (REFM-205 и дальше) двигают сетевую секцию: в какой
 * партии игрок, его сокет, переподключение, выход в хаб. Решения этой секции покрыты
 * юнит-тестами (`joinGate`, `socketFate`, `reconnectCycle`, `orderRoute`), а ПРОВОДКА —
 * ничем: что ⌂ правда закрывает сокет, что обрыв правда ведёт к дозвону, что приказ
 * правда уходит на сервер. Первый же прогон нашёл на этом пути четыре поломки (разбор —
 * REFM-204 в `docs/backlog.md`): вход по позывному падал целиком, новичку на сервере без
 * аккаунтов раскрывалось поле пароля, ‹ в партии «закрывал» невидимый экран настройки
 * вместо выхода, а обрыв выкидывал на карточку входа (и ⌂ вёл туда же вместо хаба).
 * REFM-205 добавил выход на обрыве: он не гасил дозвон, и тот через секунду возвращал
 * игрока из хаба в партию.
 *
 * Как устроен:
 *  1. прото-сервер на свободном порту — в позе прод-образа (гейт действий и замок мест
 *     включены), но без базы и без аккаунтов: вход позывным, мир каждый раз новый;
 *  2. игроцкий клиент `/` — та же сборка и тот же документ с той же CSP, что у игрока;
 *  3. сокеты страницы идут через `page.routeWebSocket`: смоук видит каждое соединение и
 *     каждое сообщение, а обрыв устраивает сам, не трогая сервер;
 *  4. позывной → хаб → обозреватель партий → свой мир → «В бой»: место принято, мир пришёл
 *     в той же странице, без перезагрузки;
 *  5. приказ из интерфейса (исследование) — сервер принял, ответ вернулся на экран;
 *  6. выход на обрыве: приказ без связи ложится в очередь, ‹ уводит в хаб, дозвона нет, и
 *     на новом входе из «Активных» (тот же документ) очередь не догоняет игрока;
 *  7. обрыв посреди партии: игрок остаётся на карте, приказ без связи ложится в очередь,
 *     клиент дозванивается в своё место по билету, и приказ доходит по новому соединению;
 *  8. выход через ‹ (тот же выход, что ⌂ на телефоне) — игрок в хабе, сокет закрыт,
 *     сервер видит уход, нового дозвона нет. Без `netSock.close()` в выходе смоук падает;
 *  9. дев-клиент `/dev` запускается: сервер отдаёт его с политикой по его же скрипту (с
 *     политикой для JSON скрипт не запускался, и страница была пустой).
 *
 * CSP. Документ отдаётся с настоящей политикой, поэтому смоук видит и её нарушения. Терпится
 * один вид — проба `eval`, которой zod выясняет, можно ли ему компилировать схемы (ловит
 * отказ и работает дальше); любое другое нарушение валит прогон. Атрибуты `style` политика
 * разрешает (правило 8 `securityHeaders.ts`): раньше она их резала, и игрок на сервере видел
 * скрытое — поле пароля, раскрытый список карт (плейтест 2026-10-09, PT-02). Поэтому смоук
 * смотрит, что ВИДНО, а не только что поставил клиент.
 *
 *   node prototype/nettest.mjs     # или pnpm run smoke:net
 */
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';

import { launchBrowser, waitForApp, withDiagnostics } from './harnessKit.mjs';

const NICK = 'SmokeNet';
/** Первая попытка дозвона — через секунду (`reconnectCycle.ts`); ждём втрое дольше. */
const NO_REDIAL_MS = 3000;

// Всегда свежая сборка: смоук стережёт правки `main.ts`, а старая `dist/` проверила бы
// не их. Сборка занимает секунды.
const built = spawnSync(process.execPath, ['prototype/build.mjs'], { stdio: 'inherit' });
if (built.status !== 0) process.exit(built.status ?? 1);

// Поза прод-образа (`deploy/docker-compose.yml`): гейт и замок мест включены. База и
// аккаунты — нет: у CI в окружении стоит `DATABASE_URL` для тестов хранилища, и сервер
// поднял бы на ней прошлые партии, а секрет JWT включил бы вход по паролю.
const env = { ...process.env, PORT: '0', HOST: '127.0.0.1', GATE: '1', SEAT_LOCK: '1' };
delete env.DATABASE_URL;
delete env.AUTH_JWT_SECRET;
const server = spawn(process.execPath, ['prototype/netserver.mjs'], {
  env,
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
const base = await new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`сервер не поднялся:\n${serverLog}`)), 60_000);
  const read = (chunk) => {
    serverLog = (serverLog + chunk).slice(-20_000);
    const m = /game\s*:\s*(http:\/\/[^\s/]+)\//.exec(serverLog);
    if (m) {
      clearTimeout(timer);
      resolve(m[1]);
    }
  };
  server.stdout.on('data', read);
  server.stderr.on('data', read);
  server.on('exit', (code) => reject(new Error(`сервер вышел с кодом ${code}:\n${serverLog}`)));
});
const stopServer = () => server.exitCode === null && server.kill();
process.on('exit', stopServer);

const json = async (path) => (await fetch(base + path)).json();
const health = () => json('/metrics/health');

/** Ждать условия (в том числе асинхронного) — с понятной ошибкой вместо таймаута. */
async function until(what, check, timeout = 15_000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    if (await check()) return;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`не дождался: ${what}`);
}

const browser = await launchBrowser();
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.setDefaultTimeout(20_000);
const pageErrors = [];
page.on('pageerror', (e) => pageErrors.push(e.message));
// Отчёты CSP браузер пишет в консоль как ошибки; разбираем их по событиям нарушения
// (там есть директива), а в консоли оставляем всё остальное. Отчёт узнаём по имени
// политики, а не по началу фразы: она меняется от версии к версии Chromium
// («Refused to apply…» у одной, «Applying inline style violates…» у той, что стоит в CI).
const consoleErrors = [];
page.on('console', (m) => {
  if (m.type() === 'error' && !m.text().includes('Content Security Policy'))
    consoleErrors.push(m.text());
});
/** Нарушения CSP за весь прогон, через все документы. */
const cspSeen = [];
await page.exposeFunction('__cspReport', (v) => cspSeen.push(v));
await page.addInitScript(() => {
  document.addEventListener('securitypolicyviolation', (e) =>
    window.__cspReport(`${e.effectiveDirective} ${e.blockedURI}`),
  );
});

/**
 * Каждое соединение страницы с сервером: адрес, что ушло, что пришло, кто закрыл.
 * `hold` — «сервер недоступен»: новое соединение закрывается, не доходя до сервера.
 */
const links = [];
let hold = false;
const parse = (m) => {
  try {
    return JSON.parse(String(m));
  } catch {
    return { type: '?' };
  }
};
await page.routeWebSocket(/\/matches\//, (ws) => {
  const link = { url: ws.url(), sent: [], got: [], closedByPage: false, ws, server: null };
  links.push(link);
  if (hold) {
    link.refused = true;
    ws.close({ code: 1013, reason: 'smoke: сервер недоступен' });
    return;
  }
  const server = (link.server = ws.connectToServer());
  ws.onMessage((m) => {
    link.sent.push(parse(m));
    server.send(m);
  });
  server.onMessage((m) => {
    link.got.push(parse(m));
    ws.send(m);
  });
  ws.onClose((code, reason) => {
    link.closedByPage = true;
    server.close({ code, reason });
  });
  server.onClose((code, reason) => ws.close({ code, reason }));
});
const live = () => links.filter((l) => !l.refused);
const welcomeOf = (link) => link?.got.find((m) => m.type === 'welcome');
const envelopes = (link) => link.sent.filter((m) => m.type === 'action.v1');
// Отказ приходит только тому, чей приказ отвергнут, — счётчики сервера для этого не годятся:
// в них и приказы ботов, которые занимают свободные места партии.
const rejections = () => links.flatMap((l) => l.got.filter((m) => m.type === 'rejection'));
/** Как показан экран подключения (он же карточка входа и обозреватель партий). */
const overlay = () =>
  page.evaluate(() => getComputedStyle(document.getElementById('connect')).display);

/** Первый приказ из окна технологий — с обходом вкладок. Начать исследование, если на
 *  него хватает ресурсов, иначе поставить тему в очередь (RQ-1): это тоже приказ серверу.
 *  Цены основной игры выше каталожных (×3 кредиты, PR #1722), и стартовой казны хватает
 *  на одну тему — второй и третий приказ смоука уходят постановкой в очередь. */
async function pickResearch() {
  const tabs = await page.$$eval('.tt-tab[data-ttab]', (els) => els.map((e) => e.dataset.ttab));
  // TT-5: приказ живёт в окошке узла — открываем доступные плитки по одной. Окошко прошлого
  // приказа ещё открыто: закрываем, иначе оно накрывает плитки веток.
  if (await page.locator('#tech .tt-modal').count()) await page.click('#tech .tt-mx');
  for (const [selector, attr, state] of [
    ['#tech .tt-mbtn[data-go]:not([disabled])', 'data-go', 'res'],
    ['#tech .tt-mq[data-q]', 'data-q', 'queued'],
  ]) {
    for (const tab of tabs) {
      await page.click(`.tt-tab[data-ttab="${tab}"]`);
      const tiles = await page.$$eval('#tech .tt-item.st-avail', (els) => els.map((e) => e.dataset.tech));
      for (const id of tiles) {
        await page.click(`#tech .tt-item[data-tech="${id}"]`);
        const take = page.locator(selector).first();
        if (await take.count()) return { take, tech: await take.getAttribute(attr), state };
        await page.click('#tech .tt-mx');
      }
    }
  }
  throw new Error('в окне технологий нельзя ни начать исследование, ни поставить его в очередь');
}
/** Приказ на экране — исследование идёт или тема в очереди: ответ сервера вернулся в клиент. */
const researching = (order) =>
  page.locator(`.tt-item.st-${order.state}[data-tech="${order.tech}"]`).waitFor({ state: 'attached' });
/** Окно технологий; первое открытие показывает поверх него карточку-вводную (ONB-3). */
async function openTech() {
  await page.click('#holo-tech');
  if (await page.locator('#intro.show').isVisible()) await page.click('#intro .in-ok');
}
/** Обрыв посреди партии: смоук рвёт обе стороны соединения, и сервер «недоступен». */
async function drop(link) {
  hold = true; // попытки дозвона отбиваются, пока не отпустим
  link.server.close({ code: 1001, reason: 'smoke: обрыв' });
  link.ws.close({ code: 1001, reason: 'smoke: обрыв' });
  await page.locator('#banner').waitFor({ state: 'visible' }); // «переподключаюсь…»
}
/** ‹ до хаба: сперва закрывает открытый слой (окно технологий), следующим нажатием выходит. */
async function exitToHub() {
  for (let i = 0; i < 4 && !(await page.locator('#hub').isVisible()); i++) {
    assert.equal(await overlay(), 'none', `после ${i} нажатий ‹ партию закрыл экран подключения`);
    await page.click('#holo-back');
    await page.waitForTimeout(200);
  }
  await page.locator('#hub').waitFor({ state: 'visible' });
}
/** Из хаба в свою партию: «Активные» ведут занятое место прямо в игру, в том же документе. */
async function rejoinFromHub() {
  const n = live().length;
  await page.click('#hub-play');
  await page.click('.mtab[data-tab="active"]');
  await page.locator('#mlist .mrow .mbtn').first().click();
  await until('вход из «Активных»', () => live().length === n + 1 && welcomeOf(live()[n]), 20_000);
  await until('карта после входа', async () => (await overlay()) === 'none');
  return live()[n];
}

try {
  await withDiagnostics(page, 'nettest', async () => {
    // --- вход позывным и заход в партию -------------------------------------------------
    await page.goto(base + '/');
    await waitForApp(page);
    if (!(await page.locator('#cwnick').isVisible())) await page.click('#clogin');
    await page.fill('#cwnick', NICK);
    // Сервер без аккаунтов: пароль новичку не раскрывают. Строка спрятана статичным
    // `style="display:none"` — его и резала политика (PT-02).
    assert.equal(
      await page.locator('#cwpassrow').isVisible(),
      false,
      'в режиме позывных поле пароля не видно',
    );
    await page.click('#cwgo');
    await page.locator('#hub').waitFor({ state: 'visible' });
    await page.click('#hub-play');
    await page.locator('#mlist .mrow .mbtn').first().waitFor({ state: 'visible' });
    // Список карт фильтра закрыт, пока его не раскрыли, и не лежит поверх фильтра числа
    // игроков; кнопка обновлений — только в APK (PT-02).
    assert.equal(await page.locator('#mf-maps').isVisible(), false, 'список карт закрыт');
    assert.equal(await page.locator('#cupd').isVisible(), false, 'кнопки обновлений нет');
    await page.locator('#mlist .mrow .mbtn').first().click();
    await page.locator('#setup').waitFor({ state: 'visible' });
    // Совет учёных уже собран по умолчанию и окном не всплывает (UIX-16.1): старт — тапом
    // по свободному миру на карте.
    const free = await page.$$eval('#setupmap [data-cand]:not([data-taken])', (cs) =>
      cs.map((c) => c.getAttribute('data-cand')),
    );
    assert(free.length > 0, 'в партии есть свободный мир');
    await page.locator(`#setupmap [data-cand="${free[0]}"]`).click();
    // Вход идёт в ЭТОЙ странице (плейтест 2026-10-17: игра открывалась отдельной страницей
    // поверх меню): метка документа переживает вход, а адрес партии встаёт в строку.
    await page.evaluate(() => (window.__sameDoc = true));
    await page.click('#setupgo');
    await until('впуск в партию', () => !!welcomeOf(live()[0]));
    await page.waitForURL(/\/game\//);
    await until('карта после входа', async () =>
      (await overlay()) === 'none' &&
      (await page.evaluate(() => getComputedStyle(document.getElementById('setup')).display)) === 'none',
    );
    assert.equal(await page.evaluate(() => window.__sameDoc), true, 'вход без перезагрузки страницы');

    const first = live()[0];
    const welcome = welcomeOf(first);
    assert(welcome, 'сервер прислал приветственный снимок');
    assert.equal(welcome.gated, true, 'гейт включён — клиент обязан слать конверты');
    assert(welcome.seatTicket, 'первый вход под замком мест выдаёт билет');
    const mine = Object.values(welcome.state.planets).filter((p) => p.owner === welcome.playerId);
    assert(mine.length > 0, `мир пришёл: у ${welcome.playerId} есть свои узлы`);
    const seats = await json(`/matches/${welcome.matchId}/seats`);
    const seat = seats.seats.find((x) => x.playerId === welcome.playerId);
    assert(seat?.taken, `место ${welcome.playerId} занято на сервере`);
    assert.equal(await page.textContent('#tbname'), NICK, 'в шапке наш позывной');
    assert.equal((await health()).players.connected, 1, 'сервер видит одно подключение');
    console.log(`✓ вход: ${NICK} сел на ${welcome.playerId}, своих узлов ${mine.length}`);

    // --- приказ из интерфейса -----------------------------------------------------------
    await openTech();
    const order1 = await pickResearch();
    await order1.take.click();
    await researching(order1);
    assert.equal(envelopes(first).length, 1, 'приказ ушёл одним конвертом гейта');
    assert.deepEqual(rejections(), [], 'сервер приказ не отверг');
    console.log(`✓ приказ: исследование ${order1.tech} принято сервером и идёт на экране`);

    // --- выход на обрыве ----------------------------------------------------------------
    // На обрыве `NET` уже ложен, а дозвон жив: выход обязан погасить и его, иначе дозвон
    // вернёт игрока из хаба в партию (REFM-205). Приказ без связи ложится в очередь и
    // умирает вместе с выходом: на следующем входе он не должен догнать игрока.
    await drop(first);
    await (await pickResearch()).take.click(); // окно технологий открыто с прошлого приказа
    await exitToHub(); // раньше первой попытки дозвона: она через секунду после обрыва
    const linksAtExit = links.length;
    hold = false;
    await page.waitForTimeout(NO_REDIAL_MS);
    assert.equal(links.length, linksAtExit, 'выход на обрыве гасит дозвон');
    assert(await page.locator('#hub').isVisible(), 'дозвон не вернул игрока из хаба в партию');
    assert(!(await page.locator('#banner').isVisible()), 'баннер переподключения ушёл с выходом');
    assert.equal((await health()).players.connected, 0, 'сервер не видит подключений');
    const second = await rejoinFromHub();
    assert.equal(welcomeOf(second).playerId, welcome.playerId, 'вход из «Активных» — в своё место');
    await page.waitForTimeout(500); // очередь ушла бы сразу за приветственным снимком
    assert.equal(envelopes(second).length, 0, 'приказ с обрыва не догнал игрока на новом входе');
    console.log('✓ выход на обрыве: игрок в хабе, дозвона нет, очередь умерла вместе с выходом');

    // --- обрыв посреди партии -----------------------------------------------------------
    await openTech();
    const before = await health();
    await drop(second);
    assert.equal(await overlay(), 'none', 'обрыв не выкидывает из партии на экран входа');
    await until('сервер увидел обрыв', async () => (await health()).players.connected === 0);
    // Приказ без связи клиент кладёт в очередь (NETA2-5) — он обязан уйти после дозвона.
    const order2 = await pickResearch();
    await order2.take.click();
    hold = false;
    await until('клиент дозвонился', () => live().length === 3 && welcomeOf(live()[2]), 20_000);
    const third = live()[2];
    assert.match(third.url, /[?&]ticket=/, 'дозвон предъявляет билет места');
    assert.equal(welcomeOf(third).playerId, welcome.playerId, 'дозвон вернул в то же место');
    await researching(order2);
    await page.locator('#banner').waitFor({ state: 'hidden' });
    assert.equal(envelopes(third).length, 1, 'отложенный приказ ушёл по новому соединению');
    const after = await health();
    assert.equal(after.players.connected, 1, 'после дозвона снова одно подключение');
    assert.equal(after.players.joins, before.players.joins + 1, 'сервер посчитал дозвон');
    console.log(
      `✓ обрыв: игрок на карте, дозвон в ${welcome.playerId} по билету, ` +
        `отложенный приказ ${order2.tech} доставлен`,
    );

    // --- выход в хаб --------------------------------------------------------------------
    const linksBeforeExit = links.length;
    await exitToHub();
    await until('страница закрыла сокет', () => third.closedByPage, 5000);
    await until('сервер увидел уход', async () => (await health()).players.connected === 0);
    await page.waitForTimeout(NO_REDIAL_MS);
    assert.equal(links.length, linksBeforeExit, 'после выхода нет попыток дозвона');
    assert(await page.locator('#hub').isVisible(), 'игрок остался в хабе');
    assert.equal(await overlay(), 'none', 'поверх хаба не легла карточка входа');
    console.log('✓ выход: игрок в хабе, сокет закрыт, сервер видит уход, дозвона нет');

    // The same three maps are offered locally and online. Archived maps remain readable,
    // but the picker no longer offers them for a new match.
    // Настройка схватки рисует карты сегментами (UIX-16.1) — их и считаем.
    await page.click('#hub-solo');
    await page.locator('#setupmaps [data-map]').first().waitFor({ state: 'visible' });
    assert.deepEqual(await page.locator('#setupmaps [data-map]').evaluateAll(
      (chips) => chips.map((chip) => chip.getAttribute('data-map')),
    ), ['duel-1', 'ffa-4', 'team-2v2', 'team-3v3', 'ffa-20', 'ffa-50']);
    await page.click('#setupcancel');
    assert.equal(await page.locator('#hub-sector-zero').isVisible(), true);
    assert.equal(await page.locator('#hub-proving-ground').isVisible(), false);
    console.log('✓ карты: меню предлагает 1 на 1, FFA на 4, 20 и 50 игроков, 2 на 2 и 3 на 3');

    // --- дев-клиент ---------------------------------------------------------------------
    // Его отдаёт тот же сервер, но другим маршрутом, и политика ему нужна своя — по его
    // собственному скрипту. С политикой для JSON скрипт не запускался, и `/dev` был пустым.
    const devPage = await browser.newPage();
    try {
      await devPage.addInitScript(() => {
        window.__csp = [];
        document.addEventListener('securitypolicyviolation', (e) =>
          window.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`),
        );
      });
      const readyProbe = devPage.waitForResponse((response) => response.url() === `${base}/ready`);
      await devPage.goto(`${base}/dev`);
      await waitForApp(devPage);
      assert.deepEqual(await (await readyProbe).json(), { ready: true }, 'hosted game checks readiness at startup');
      // `waitForApp` ждёт снятия `app-starting`, а ставит его сам скрипт: не запустись он,
      // ждать было бы нечего. Покров BOOT-1 стоит в разметке, и снимает его только скрипт.
      assert.equal(
        await devPage.evaluate(() => document.body.classList.contains('app-booting')),
        false,
        'скрипт дев-клиента выполнился и снял покров',
      );
      const devCsp = await devPage.evaluate(() => window.__csp);
      assert.deepEqual(
        devCsp.filter((v) => v !== 'script-src eval'),
        [],
        'дев-клиент запускается без нарушений CSP',
      );
    } finally {
      await devPage.close();
    }
    console.log('✓ дев-клиент: /dev запускается под политикой по своему скрипту');

    // --- чистота прогона ----------------------------------------------------------------
    assert.deepEqual(rejections(), [], 'сервер не отверг ни одного нашего приказа');
    assert.deepEqual(pageErrors, [], 'страница не выбросила исключений');
    assert.deepEqual(consoleErrors, [], 'в консоли нет ошибок');
    assert.deepEqual(
      cspSeen.filter((v) => v !== 'script-src eval'),
      [],
      'нарушений CSP нет',
    );
  });
  console.log(
    '\n✓ net smoke: вход позывным, приказ, выход на обрыве, обрыв с дозвоном и очередью, выход в хаб, дев-клиент\n',
  );
} finally {
  await browser.close();
  stopServer();
}
