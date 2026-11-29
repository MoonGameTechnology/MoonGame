// scripts/docs-check.mjs — `pnpm run docs-check`: целостность графа знаний в docs/.
//
// docs/ — это и есть граф знаний проекта (сотни перекрёстных ссылок между
// state.md / backlog.md / роадмапами), и рабочее соглашение требует «сверять
// доки с реальностью». Этот скрипт делает исполняемой ровно одну гарантию:
// каждая ссылка на .md-файл указывает на существующий файл, а зонные теги
// backlog'а берутся из известного словаря (правило «один кирпич — одна зона»
// живёт на блоках; словарь не даёт зонам тихо расползаться опечатками).
//
// Без зависимостей, как game-client/doctor.mjs. Части:
//   1. Markdown-ссылки `[текст](путь.md)` — резолв относительно файла-источника.
//   2. Backtick-упоминания `имя.md` — резолв от корня, от файла, либо по
//      уникальному имени файла в репозитории (так доки и ссылаются друг на друга).
//   3. Словарь зон в docs/backlog.md: каждый тег `[зона]` ∈ известному набору
//      (комбинированные `[a/b]` проверяются почастно).
//   4. Статусы кирпичей backlog'а: символ ∈ словарю легенды, а блокировка `🔒(ID)`
//      не указывает на кирпич, который уже ✅ или 🗑 (мёртвая блокировка держит
//      запертой работу, которую давно можно брать, — расчистка 2026-09-01 сняла
//      пять ложных замков и два самодельных символа статуса).
//   6. Достижимость: документ в docs/, на который не ссылается ни один живой док, —
//      сирота. Проверки 1–2 ловят ссылку в никуда; эта ловит обратное — файл, в
//      который не ведёт ничто (CONV-19).
//   5. Живость блокировок в ТЕМАТИЧЕСКИХ РОАДМАПАХ (`docs/*roadmap*.md`), где кирпич
//      объявлен заголовком `### PE-1.1 · … 🔒(PE-0.1)`. Индекс статусов общий с
//      backlog'ом, потому что роадмапы запираются и на его бирки (F1…F5) тоже —
//      расчистка CONV-14 сняла так 70 замков, из них 60 не держали вообще ничего.
//
// Осознанные исключения — с причиной и датой (конвенция .trivyignore):
//   - docs/reviews/** не проверяется: это ДАТИРОВАННЫЕ исторические снапшоты,
//     им позволено ссылаться на имена, актуальные на их дату (в т.ч. на
//     предложенные и отклонённые доки).
//   - ALLOW: точечные forward-ссылки на ещё не созданные файлы.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, dirname, normalize, basename, sep } from 'node:path';

const ROOT = normalize(join(import.meta.dirname, '..'));

/** Каталоги, в которые обход не заходит (не наш контент / артефакты). */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage', '.claude']);

/** Датированные исторические снапшоты — ссылки в них не проверяются (см. шапку).
 *  `docs/archive` — прежние полные тексты живых доков, снятые при сжатии в снимок
 *  (первый — `state-2026-10-19.md`, 2026-10-19), и устаревшие разборы, перенесённые
 *  туда по решению владельца 2026-10-25: верны на свою дату, их не правят. */
const HISTORICAL = [normalize('docs/reviews'), normalize('docs/archive')];

/** Осознанные forward-ссылки на ещё не созданные файлы (причина + дата). */
const ALLOW = new Set([
  'core-engine.md', // запланированный архитектурный док — GDD §5.2 прямо зовёт его «ещё не созданным» · 2026-07
  'playtest-logs/2026-06-26-notes.md', // пример имени файла, который СОЗДАЁТ автор плейтеста по шаблону · 2026-07
]);

/**
 * Документы, которым позволено не иметь входящих ссылок (проверка 6).
 *
 * Конвенция та же, что у ALLOW: причина и дата. Каталоги датированных снапшотов
 * перечислены ниже отдельно — здесь только точечные исключения.
 */
const STANDALONE = new Set([]);

/** Каталоги ДАТИРОВАННЫХ снапшотов: их не требуют достижимыми и они не делают
 *  достижимым чужое. Ссылка из отчёта от 27 июня не означает, что документ найдёт
 *  тот, кто читает доки сегодня. */
const DATED = [normalize('docs/reviews'), normalize('docs/research'), normalize('docs/archive')];

/** Словарь зон backlog'а — зеркалит легенду «## Зоны» в docs/backlog.md. */
const ZONES = new Set(['core', 'act', 'srv', 'cli', 'proto', 'data', 'docs', 'sec', 'ops']);

// --- обход репозитория ---------------------------------------------------------

/** Все файлы репо (рекурсивно, включая скрытые каталоги вроде .github). */
function walk(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) {
      if (!SKIP_DIRS.has(name)) walk(full, out);
    } else {
      out.push(full);
    }
  }
  return out;
}

const allFiles = walk(ROOT).map((f) => normalize(f).slice(ROOT.length + 1));
const fileSet = new Set(allFiles);
// имя файла → сколько раз встречается (для резолва «голых» упоминаний `имя.md`)
const byBasename = new Set(allFiles.map((f) => basename(f)));

const mdFiles = allFiles.filter(
  // `sep`, не '/': normalize даёт платформенный разделитель — с '/' историческое
  // исключение не срабатывало на Windows и локальный гейт краснел на чистом main.
  (f) => f.endsWith('.md') && !HISTORICAL.some((h) => f.startsWith(h + sep)),
);

// --- проверки ------------------------------------------------------------------

const problems = [];

/** Существует ли цель `ref`, упомянутая в файле `src`? */
function resolves(src, ref) {
  const target = ref.replace(/#.*$/, ''); // ссылка на секцию — проверяем файл
  if (target === '' || target.includes('*')) return true; // якорь / шаблон-маска — не файл
  if (ALLOW.has(target)) return true;
  const fromRoot = normalize(target.replace(/^\//, ''));
  if (fileSet.has(fromRoot)) return true;
  // `.claude/` обход пропускает (SKIP_DIRS), но скиллы в нём — наши: путь проверяем по диску.
  // До 2026-10-25 такие упоминания проходили лишь по совпадению имени `SKILL.md` со
  // скиллом в `.devin/`, удалённым при ревизии документации.
  if (fromRoot.startsWith(normalize('.claude/skills') + sep) && existsSync(join(ROOT, fromRoot))) return true;
  const fromFile = normalize(join(dirname(src), target));
  if (fileSet.has(fromFile)) return true;
  // «голое» упоминание `имя.md` — так доки ссылаются друг на друга через каталоги
  return byBasename.has(basename(target));
}

for (const file of mdFiles) {
  const text = readFileSync(join(ROOT, file), 'utf8');

  // 1. markdown-ссылки [..](x.md) — только относительные (http/mailto не наши)
  for (const m of text.matchAll(/\]\(([^)\s]+?\.md)(#[^)]*)?\)/g)) {
    const ref = m[1];
    if (/^[a-z]+:/i.test(ref)) continue; // http(s)://, mailto:
    if (!resolves(file, ref)) problems.push(`${file}: битая ссылка → ${ref}`);
  }

  // 2. backtick-упоминания `x.md` (в т.ч. с путём)
  for (const m of text.matchAll(/`([A-Za-z0-9._/*-]+\.md)`/g)) {
    if (!resolves(file, m[1])) problems.push(`${file}: висячее упоминание → \`${m[1]}\``);
  }
}

// 3. словарь зон backlog'а
// Бэклог — два файла: живые кирпичи в `backlog.md`, закрытые — в `backlog-archive.md`
// (выносит `scripts/archive-done-bricks.mjs`). Проверки ниже читают их как один бэклог:
// блокировка `🔒(ID)` на уехавший в архив кирпич должна оставаться видимой как мёртвая.
const BACKLOG_FILES = ['docs/backlog.md', 'docs/backlog-archive.md'].filter((f) => existsSync(join(ROOT, f)));
const backlogTexts = BACKLOG_FILES.map((f) => ({ file: f, text: readFileSync(join(ROOT, f), 'utf8') }));
const backlog = backlogTexts.map((b) => b.text).join('\n');
for (const m of backlog.matchAll(/`\[([a-z/+-]+)\]`/g)) {
  for (const part of m[1].split('/')) {
    if (!ZONES.has(part)) {
      problems.push(`docs/backlog.md: неизвестная зона \`[${m[1]}]\` (словарь: ${[...ZONES].join(', ')})`);
      break;
    }
  }
}

// 4. статусы кирпичей backlog'а: словарь + живость блокировок.
//
// Статус читают вместо тела кирпича («что можно брать?»), поэтому врёт он дорого, а
// проверить его глазами нельзя: кирпичей больше пятисот. Ловим два вида гнили, оба
// найдены расчисткой 2026-09-01: самодельный символ (❌/🟡 рядом с 🗑/🔶 — один смысл,
// два написания) и блокировка на кирпич, который давно закрыт (CONV-12 ждал закрытый
// CONV-11, G2 — закрытый G1, LARS-2 — закрытый LARS-1).
//
// Зависимость, которой нет НИ В ОДНОМ доке (`🔒(Этап 7)`, `🔒(фаза HTTPS-3)` — этап или
// фаза, а не кирпич), не проверяется: её статуса не существует, а гадать хуже, чем
// молчать. Зато кирпич из соседнего роадмапа (`🔒(EC-1.1)`) теперь проверяется — индекс
// ниже общий на все доки.
const STATUSES = ['✅', '⏳', '🔶', '🔒', '🗑'];
// Кирпич: `- **ID** <статус>`. Единственная законная строка без статуса — указатель
// «→ **перенесено в**» (так уехали SHIP-7..11 в shuttles-roadmap.md).
// Статус — первый символ после имени, поэтому альтернатива со словарём стоит ПЕРЕД
// «жадным» `\S+`: `🔒(CONV-12)` и `✅(прототип)` — законные уточнения при законном
// статусе, а `\S+` ловит целиком чужой символ (`❌`, `🟡`), чтобы назвать его в ошибке.
const BRICK_RE =
  /^- \*\*([A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*(?:\.\.[A-Za-z0-9]+)?)\*\*[ \t]*(✅|⏳|🔶|🔒|🗑|→|\S+)/gm;
const MOVED = '→';

/** Заголовок-кирпич роадмапа: `### PE-1.1 · Название … 🔒(PE-0.1) — M`. Статус берём как
 *  ПЕРВЫЙ словарный символ строки: у роадмапов он стоит вольнее, чем в backlog'е
 *  (`— ✅ решено`, `v1 ✅ … v2 ⏳`), поэтому словарь символов здесь не энфорсится — только
 *  живость блокировок, ради которой этот индекс и собирается. */
const ROADMAP_HEAD_RE = /^#{2,4} ([A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*) · (.*)$/gm;
/** Зависимость может нести пояснение (`EC-1.1 — \`economy-roadmap.md\``): id — первый токен. */
const depId = (raw) => (/^[A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*/.exec(raw.trim()) ?? [''])[0];

const brickStatus = new Map();
for (const m of backlog.matchAll(BRICK_RE)) {
  const [, id, mark] = m;
  if (mark === MOVED) continue;
  if (!STATUSES.includes(mark)) {
    problems.push(
      `docs/backlog.md: у кирпича ${id} статус «${mark}» вне словаря (${STATUSES.join(' ')}) — ` +
        'см. легенду «## Статусы»',
    );
    continue;
  }
  brickStatus.set(id, mark);
}

// Роадмапы дописывают в тот же индекс: статусы живут в двух формах, но блокировки ходят
// между ними в обе стороны, и разделённый индекс не увидел бы ни одной такой ссылки.
const roadmaps = mdFiles.filter((f) => /roadmap.*\.md$/.test(basename(f)));
const roadmapHeads = new Map(); // файл → [{ id, head }]
for (const file of roadmaps) {
  const text = readFileSync(join(ROOT, file), 'utf8');
  const heads = [];
  for (const m of text.matchAll(ROADMAP_HEAD_RE)) {
    const [, id, head] = m;
    const mark = /(✅|⏳|🔶|🔒|🗑)/.exec(head);
    if (mark && !brickStatus.has(id)) brickStatus.set(id, mark[1]);
    heads.push({ id, head });
  }
  roadmapHeads.set(file, heads);
}

/** Одна проверка на оба формата: блокировка не смеет указывать на закрытый кирпич. */
const checkLocks = (where, id, deps) => {
  for (const raw of deps.split(',')) {
    const dep = depId(raw);
    const st = brickStatus.get(dep);
    if (st === '✅' || st === '🗑') {
      problems.push(
        `${where}: ${id} заперт на ${dep}, а тот уже ${st} — мёртвая блокировка, ` +
          'смени статус или укажи настоящую зависимость',
      );
    }
  }
};

for (const { file, text } of backlogTexts) {
  for (const m of text.matchAll(/^- \*\*([A-Za-z0-9.-]+)\*\*[ \t]*🔒\(([^)]*)\)/gm)) {
    checkLocks(file, m[1], m[2]);
  }
}
for (const [file, heads] of roadmapHeads) {
  for (const { id, head } of heads) {
    const lock = /🔒\(([^)]*)\)/.exec(head);
    if (lock) checkLocks(file, id, lock[1]);
  }
}

// 6. счётчики модулей в docs/state.md §9 против КОДА.
//
// Числа модулей уже разъезжались молча: доки говорили 33/34, `DEV_MODULES` — 29, а в
// каталоге лежало 35. Ссылка на файл проверяема, а число — нет, поэтому оно и гниёт.
// Здесь число становится проверяемым: §9 объявлен единственным домом счётчика, а
// соседние доки ссылаются на него вместо своей копии.
//
// Источники правды берём максимально дёшево и без парсинга TS:
//   - каталог модулей — просто список файлов;
//   - `DEV_MODULES` — через ЗАКРЕПЛЁННЫЙ список id в moduleManifest.test.ts; сам он
//     сверяется с настоящим `DEV_MODULES` витестом (инвариант #6), так что цепочка
//     замкнута: код → сторож манифеста → этот скрипт → state.md;
//   - `MODULES` прототипа своего числа больше не имеет: с SLIM-4 это тот же массив
//     `GAME_MODULES`, что и `DEV_MODULES`, и это держит витест (`protokernel.test.ts`).
const counts = (() => {
  const modDir = join(ROOT, 'packages/shared-core/src/modules');
  const files = readdirSync(modDir).filter((f) => f.endsWith('.ts') && !f.includes('.test.')).length;

  const guard = readFileSync(join(ROOT, 'packages/server/src/moduleManifest.test.ts'), 'utf8');
  const pinned = guard.match(/const PINNED_MODULE_IDS = \[([\s\S]*?)\n\];/);
  // Только строки-элементы: комментарии внутри массива элементами не являются.
  const dev = pinned
    ? pinned[1].split('\n').filter((l) => l.trim().startsWith("'")).length
    : null;

  return { files, dev };
})();

const state = readFileSync(join(ROOT, 'docs/state.md'), 'utf8');
/** Достать число из §9 по метке, которой оно подписано в таблице/тексте. */
const claim = (re) => {
  const m = state.match(re);
  return m ? Number(m[1]) : null;
};
const CLAIMS = [
  // Форма слова зависит от числа (35 модулей / 34 модуля / 31 модуль) — если её не
  // допустить, подмена числа выглядела бы как «счётчик удалили», и сообщение об ошибке
  // отправило бы чинить не то.
  ['модулей в каталоге', claim(/\*\*(\d+) модул(?:ь|я|ей)\*\* на микроядре/), counts.files],
  ['GAME_MODULES', claim(/`gameModules\.ts`\) \| \*\*(\d+)\*\*/), counts.dev],
];
for (const [what, said, real] of CLAIMS) {
  if (real === null) {
    problems.push(`docs-check: не удалось прочитать из кода счётчик «${what}» — проверка счётчиков сломана, почини её`);
  } else if (said === null) {
    problems.push(`docs/state.md §9: счётчик «${what}» не найден — он объявлен единственным домом этого числа, не удаляй его`);
  } else if (said !== real) {
    problems.push(`docs/state.md §9: «${what}» — в доке ${said}, в коде ${real}`);
  }
}

// 6а. state.md — снимок, а не журнал: потолок строк.
//
// Снимок дважды разрастался в журнал: 2026-10-19 его сжали до ~500 строк, к 2026-11-08 он
// снова вырос до 1300, потому что каждый PR дописывал абзац о своей фиче. Правило «факт —
// одна-три строки» гнило молча; потолок делает рост видимым в том PR, который его перешёл.
const STATE_MAX_LINES = 650;
const stateLines = state.split('\n').length - (state.endsWith('\n') ? 1 : 0);
if (stateLines > STATE_MAX_LINES) {
  problems.push(
    `docs/state.md: ${stateLines} строк при потолке ${STATE_MAX_LINES} — это снимок, а не журнал: ` +
      'сожми соседние факты до одной-трёх строк, подробности унеси в тематический док по ссылке ' +
      '(скилл sync-state-doc); потолок поднимают только явной правкой с причиной в PR',
  );
}

// --- 6. индекс кирпичей: генерируется здесь же и сверяется гейтом -----------------
//
// ЗАЧЕМ. Вопрос «есть ли уже кирпич про X?» задают ПЕРЕД тем, как завести новый, а
// отвечать на него приходилось перебором: двенадцать тысяч строк `backlog.md` плюс
// полтора десятка роадмапов. Дубль ловился везением (SEC-31 едва не завели вторым — его
// нашли с пятого запроса). Индекс сводит ответ к одному поиску по строке.
//
// ПОЧЕМУ БЕЗ НОМЕРА СТРОКИ (WIKI-2). Адрес печатался как `docs/backlog.md:3848`, и это
// делало индекс конфликтным по построению: вставка одного кирпича в середину бэклога
// сдвигает номера у всего, что ниже, и перегенерация переписывает сотни строк из тысячи с
// лишним. Два PR, заводящие по кирпичу в РАЗНЫХ местах, расходились гарантированно — даже
// когда смыслово не пересекались (за один час работы это случилось трижды подряд). Теперь
// строка индекса меняется только вместе с самим кирпичом, а ищется он по id: id уникален,
// а прыгнуть по `файл:строка` в Markdown всё равно нельзя.
//
// ПОЧЕМУ ЗДЕСЬ, А НЕ ОТДЕЛЬНЫМ СКРИПТОМ. Разбор кирпичей уже сделан выше — ради проверки
// статусов и живости блокировок. Второй парсер той же разметки разошёлся бы с первым, и
// индекс начал бы врать увереннее, чем молчал бы его отсутствие. Здесь он собирается из
// тех же строк, а гейт краснеет на расхождении файла с разбором — то есть протухнуть
// индекс не может по построению, ровно как и остальные проверки этого скрипта.
const INDEX_FILE = normalize('docs/bricks-index.md');

/** Зоны строки кирпича: `[proto]` в бэклоге и `[core][data]` в роадмапах — одним проходом. */
const zonesOf = (line) => {
  const found = new Set();
  for (const m of line.matchAll(/\[([a-z/+-]+)\]/g)) {
    for (const part of m[1].split('/')) if (ZONES.has(part)) found.add(part);
  }
  return [...found].join(' ');
};

/** Заголовок в одну строку: без разметки, без статуса, без размера — и без `|`, иначе
 *  он порвал бы таблицу, в которую его же и кладут. */
const brickTitle = (rest) => {
  const bold = /\*\*(.+?)\*\*/.exec(rest); // в бэклоге заголовок жирный: «— **Что.** тело»
  const t = (bold ? bold[1] : rest)
    // Зоны из заголовка вон во всех трёх встречающихся написаниях: `[proto]`, слитное
    // `[core][data]` и голое [sec] без кавычек. Словарь берётся из ZONES, чтобы не
    // завести второй список и не вырезать заодно обычный текст в скобках.
    .replace(new RegExp('`?(?:\\[(?:' + [...ZONES].join('|') + ')\\])+`?', 'g'), ' ')
    // Флаг `u` обязателен: без него класс — это набор UTF-16 ЕДИНИЦ, а 🔶/🔒/🗑 состоят
    // из суррогатной пары. Класс тогда содержит `\ud83d` сам по себе и выгрызает первую
    // половину у ЛЮБОГО другого эмодзи в заголовке (поймано на 🔁 в conveyors-roadmap).
    .replace(/[✅⏳🔶🔒🗑](\([^)]*\))?/gu, ' ')
    .replace(/—\s*[SMLХ]+\s*$/u, ' ')
    .replace(/[`*_]/g, '')
    .replace(/\|/g, '/')
    .replace(/\s+/g, ' ')
    .replace(/^\s*\d{4}-\d{2}-\d{2}\s*/, '') // дата закрытия: «✅ 2026-09-09 — Заголовок»
    .replace(/^\s*[—–-]\s*/, '') // тире-разделитель «ID — заголовок» без жирного заголовка
    .trim();
  // Режем по КОДОВЫМ ТОЧКАМ, а не по units: `slice` рубит суррогатную пару пополам, и в
  // строке остаётся половинка эмодзи. На диск она уезжает как `\uFFFD`, читается обратно
  // уже другой — то есть индекс расходился бы сам с собой на каждом прогоне, и сторож
  // свежести краснел бы вечно. Поймано ровно так.
  const chars = [...t];
  return chars.length > 100 ? `${chars.slice(0, 99).join('')}…` : t;
};

/** Путь в выводе — всегда через '/', иначе индекс расходится между Windows и Linux и
 *  гейт краснеет на чистой ветке (та же грабля, что у HISTORICAL выше). */
const slash = (f) => f.split(sep).join('/');

const indexRows = [];
{
  const RE = /^- \*\*([A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*(?:\.\.[A-Za-z0-9]+)?)\*\*[ \t]*(✅|⏳|🔶|🔒|🗑)/;
  for (const { file, text } of backlogTexts) {
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i++) {
      const m = RE.exec(lines[i]);
      if (!m) continue;
      indexRows.push({
        id: m[1],
        mark: m[2],
        zones: zonesOf(lines[i]),
        where: file,
        title: brickTitle(lines[i].slice(m[0].length)),
      });
    }
  }
}
for (const file of [...roadmaps].sort()) {
  const lines = readFileSync(join(ROOT, file), 'utf8').split('\n');
  const RE = /^#{2,4} ([A-Za-z][A-Za-z0-9]*(?:[-.][A-Za-z0-9]+)*) · (.*)$/;
  for (let i = 0; i < lines.length; i++) {
    const m = RE.exec(lines[i]);
    if (!m) continue;
    const mark = /(✅|⏳|🔶|🔒|🗑)/.exec(m[2]);
    if (!mark) continue; // заголовок фазы без статуса — не кирпич, гадать не будем
    indexRows.push({
      id: m[1],
      mark: mark[1],
      zones: zonesOf(lines[i]),
      where: slash(file),
      title: brickTitle(m[2]),
    });
  }
}

const indexText = [
  '# Индекс кирпичей — что где лежит и в каком статусе',
  '',
  '<!-- ГЕНЕРИРУЕТСЯ scripts/docs-check.mjs. Руками не править: гейт сверяет этот файл с',
  '     разбором бэклога и роадмапов и краснеет на расхождении. Перегенерировать —',
  '     node scripts/docs-check.mjs --write-index -->',
  '',
  '> **Зачем файл нужен.** «Есть ли уже кирпич про X?» — вопрос ПЕРЕД тем, как завести',
  '> новый. Без индекса ответ стоил перебора двенадцати тысяч строк бэклога и полутора',
  '> десятков роадмапов, и дубль ловился везением. Здесь он находится одним поиском.',
  '',
  '> **Источник правды — не этот файл.** Тело кирпича, его условие готовности и разбор',
  '> живут в файле из колонки «Где» — ищи там по id кирпича, он уникален. Номера строки',
  '> здесь нет намеренно (WIKI-2): с ним индекс конфликтовал почти в каждом параллельном',
  '> PR, потому что вставка кирпича в середину бэклога сдвигала адреса у всего, что ниже.',
  '',
  `> Статусы: ${STATUSES.join(' ')} — легенда в разделе «## Статусы» бэклога.`,
  '',
  '| ID | Ст. | Зоны | Где | Заголовок |',
  '| --- | --- | --- | --- | --- |',
  ...indexRows.map((r) => `| ${r.id} | ${r.mark} | ${r.zones} | \`${r.where}\` | ${r.title} |`),
  '',
].join('\n');

// --- 7. индекс документов: какой док про что --------------------------------------
//
// ЗАЧЕМ. Индекс кирпичей отвечает «есть ли уже задача про X», но не «где про X написано».
// README и state.md ведут по десятку ключевых документов; остальные ~88 файлов `docs/`
// находились по догадке об имени, а чтобы понять, о чём файл, его надо было открыть
// целиком. Здесь тот же приём, что и выше: индекс собирается из самих документов, и гейт
// краснеет на расхождении — то есть протухнуть он не может по построению.
//
// ОПИСАНИЕ НЕ ПИШЕТСЯ РУКАМИ. Заголовок и первая строка вступления берутся из шапки дока:
// рукописная аннотация разошлась бы с документом на первой же правке, и индекс начал бы
// врать увереннее, чем молчал бы его отсутствие (тот же довод, что у индекса кирпичей).
const DOC_INDEX_FILE = normalize('docs/index.md');

/** Текст в ячейку: без разметки и без `|`, обрезан по КОДОВЫМ точкам (см. brickTitle). */
const cell = (text, limit) => {
  const t = (text || '')
    .replace(/^>+\s*/, '') // шапка-цитата
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    // Ссылка схлопывается до своего ТЕКСТА: оставь путь — и проверка ссылок выше начнёт
    // резолвить его относительно docs/index.md, где он не лежит, а гейт покраснеет на
    // файле, который сам же и сгенерировал.
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[`*_]/g, '')
    .replace(/\|/g, '/')
    .replace(/\s+/g, ' ')
    .trim();
  const chars = [...t];
  return chars.length > limit ? `${chars.slice(0, limit - 1).join('')}…` : t;
};

/** Шапка документа: H1 и первая содержательная строка под ним. */
const docHead = (text) => {
  const lines = text.split('\n');
  let i = 0;
  let title = '';
  for (; i < lines.length; i++) {
    const m = /^#\s+(.+)$/.exec(lines[i]);
    if (m) {
      title = m[1];
      i++;
      break;
    }
  }
  let about = '';
  let inComment = false;
  for (; i < lines.length; i++) {
    const l = lines[i].trim();
    if (!l) continue;
    if (inComment) {
      if (l.includes('-->')) inComment = false;
      continue;
    }
    if (l.startsWith('<!--')) {
      if (!l.includes('-->')) inComment = true;
      continue;
    }
    if (l.startsWith('#')) break; // сразу следующий заголовок — вступления у дока нет
    about = l;
    break;
  }
  return { title: cell(title, 80), about: cell(about, 160) };
};

const docsByDir = new Map();
for (const f of allFiles.filter((f) => f.startsWith('docs' + sep) && f.endsWith('.md')).sort()) {
  if (f === DOC_INDEX_FILE) continue; // сам себя индекс не описывает
  const dir = slash(dirname(f));
  if (!docsByDir.has(dir)) docsByDir.set(dir, []);
  docsByDir.get(dir).push(f);
}
// `docs/` первым, подкаталоги следом по алфавиту — читателю нужен корень, а не reviews.
const docDirs = [...docsByDir.keys()].sort((a, b) => (a === 'docs' ? -1 : b === 'docs' ? 1 : a.localeCompare(b)));

let docCount = 0;
const docSections = [];
for (const dir of docDirs) {
  docSections.push(`## ${dir}/`, '', '| Документ | Заголовок | Про что |', '| --- | --- | --- |');
  for (const f of docsByDir.get(dir)) {
    const { title, about } = docHead(readFileSync(join(ROOT, f), 'utf8'));
    docCount++;
    docSections.push(`| \`${slash(f)}\` | ${title} | ${about} |`);
  }
  docSections.push('');
}

const docIndexText = [
  '# Индекс документов — какой док про что',
  '',
  '<!-- ГЕНЕРИРУЕТСЯ scripts/docs-check.mjs. Руками не править: гейт сверяет этот файл с',
  '     шапками самих документов и краснеет на расхождении. Перегенерировать —',
  '     node scripts/docs-check.mjs --write-index -->',
  '',
  '> **Зачем файл нужен.** «В каком доке искать про X?» — вопрос ПЕРЕД чтением. README и',
  '> `state.md` ведут по десятку ключевых документов, остальные находились по догадке об',
  '> имени: чтобы понять, о чём файл, его приходилось открывать целиком.',
  '',
  '> **Источник правды — не этот файл.** Заголовок и описание берутся из шапки самого',
  '> документа: правится док — меняется строка здесь. Обратного пути нет, править индекс',
  '> руками бессмысленно — гейт вернёт как было.',
  '',
  ...docSections,
].join('\n');

// Оба индекса живут по одному режиму: `--write-index` пишет, обычный прогон сверяет.
// Второй стандарт на тот же механизм развёл бы их поведение — и один из индексов начал бы
// протухать молча.
const INDEXES = [
  [INDEX_FILE, indexText, `индекс кирпичей разошёлся с бэклогом/роадмапами`, `${indexRows.length} строк`],
  [DOC_INDEX_FILE, docIndexText, `индекс документов разошёлся с шапками docs/`, `${docCount} документов`],
];
for (const [file, text, complaint, size] of INDEXES) {
  if (process.argv.includes('--write-index')) {
    writeFileSync(join(ROOT, file), text);
    console.log(`docs-check: индекс перезаписан — ${size} → ${slash(file)}`);
  } else if ((fileSet.has(file) ? readFileSync(join(ROOT, file), 'utf8') : null) !== text) {
    problems.push(`${slash(file)}: ${complaint} — перегенерируй: \`node scripts/docs-check.mjs --write-index\``);
  }
}

// 6. СИРОТЫ: документ, на который не ссылается ни один живой док.
//
// Проверки 1–2 смотрят НАРУЖУ («эта ссылка куда-то ведёт?») и никогда внутрь («на этот
// файл хоть кто-то ссылается?»). Из-за этого документ мог быть идеально валидным, лежать
// в обоих индексах — и оставаться недостижимым ни по одному пути, которым читатель
// реально ходит: навигация идёт README → state.md → ключевые доки, а не листанием
// плоской таблицы на сотню строк. Так 537 строк принятого владельцем дизайна по
// местностям карты пролежали незамеченными, пока по той же теме не начали делать работу
// заново (CONV-19).
//
// Генерируемые индексы источниками НЕ считаются: они перечисляют вообще всё, и с ними
// сиротой не оказался бы никто — проверка стала бы декорацией.
const GENERATED = new Set([INDEX_FILE, DOC_INDEX_FILE]);
const dated = (f) => DATED.some((d) => f.startsWith(d + sep));
const linkSources = mdFiles.filter((f) => !GENERATED.has(f) && !dated(f));
const sourceText = linkSources.map((f) => readFileSync(join(ROOT, f), 'utf8'));

for (const doc of allFiles.filter((f) => f.startsWith('docs' + sep) && f.endsWith('.md'))) {
  if (GENERATED.has(doc) || dated(doc) || STANDALONE.has(slash(doc))) continue;
  const name = basename(doc);
  // Достижимым считается упоминание ИМЕНИ файла: доки ссылаются друг на друга и полным
  // путём, и голым именем (см. `resolves`), поэтому мерка здесь та же, что там.
  const reachable = linkSources.some((src, i) => src !== undefined && sourceText[i].includes(name) && src !== doc);
  if (!reachable) {
    problems.push(
      `${slash(doc)}: документ-сирота — на него не ссылается ни один живой док. ` +
        `Сошлись на него из родительского (обычно роадмап той же темы) либо, если он ` +
        `намеренно отдельный, добавь его в STANDALONE с причиной и датой`,
    );
  }
}

// --- вердикт ---------------------------------------------------------------------

if (problems.length > 0) {
  console.error(`docs-check: ${problems.length} проблем(ы) целостности docs/:\n`);
  for (const p of problems) console.error(`  ✗ ${p}`);
  console.error(
    '\nПравь ссылку/зону/статус, либо — для осознанной forward-ссылки — добавь её в ALLOW\n' +
      'внутри scripts/docs-check.mjs с причиной и датой (конвенция .trivyignore).',
  );
  process.exit(1);
}
console.log(
  `docs-check: OK — ${mdFiles.length} md-файлов, ссылки целы, зоны и статусы из словаря ` +
    `(кирпичей: ${brickStatus.size} с роадмапами), блокировки живые.`,
);
