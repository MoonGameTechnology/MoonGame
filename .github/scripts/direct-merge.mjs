#!/usr/bin/env node
// Вливает зелёный PR в `main`, когда у репозитория НЕТ merge queue (приватный репозиторий
// без тарифа с очередью, решение владельца 2026-11-26). Делает то же, что делала очередь:
// вливает только «свежий main + PR», проверенный обязательными чеками.
//
//   node .github/scripts/direct-merge.mjs
//
// Env: GH_TOKEN, REPO=owner/name, PR=<номер>, STATE=<mergeStateStatus из automerge>,
// BASE=<ветка по умолчанию>, NO_UPDATE=1 — не подтягивать `main` (см. `decide`).
// Последняя строка вывода — `ACTION=<merge|update|wait>`, её читает подметание.
//
// ТРИ ИСХОДА.
//   merge  — головной коммит содержит свежий `main`, каждый обязательный чек на НЁМ
//            зелёный: вливаем с `sha` (если автор успел запушить — GitHub откажет).
//   update — PR отстал от `main`, конфликтов нет, обязательные чеки зелёные: подтягиваем `main` в ветку PR и
//            запускаем `CI` и `Security scan` вручную на новом коммите. Пуш токеном
//            Actions новых прогонов не порождает, поэтому запуск явный; их завершение
//            снова разбудит automerge, и он вольёт PR уже по первому исходу.
//   wait   — что-то не готово (чек красный или ещё идёт, конфликт): ничего не делаем.
//
// ПОСЛЕ СЛИЯНИЯ. Push в `main`, сделанный токеном Actions, тоже не запускает воркфлоу:
// без явного запуска не собрался бы образ прода (`image.yml`), сайт (`pages.yml`) и APK
// (`android.yml`). Запускаем их на `main` сами.
//
// Pure Node (global fetch), без зависимостей — как why-not-merging.mjs.

/** Обязательные чеки (CONTRIBUTING.md, «Required-чеки»). Ранний push-прогон ветки зовёт
 *  те же джобы с префиксом «Branch — »; их успех тоже засчитывается. */
export const REQUIRED_CHECKS = [
  'lint · typecheck · test · audit',
  'SAST patterns (Semgrep)',
  'Secrets — tree (Gitleaks)',
  'SCA — osv.dev (OSV-Scanner)',
  'Vuln + IaC — files (Trivy fs)',
  'Vuln — built image base OS (Trivy image)',
];

/** Воркфлоу, которые запускал push в `main`. */
export const AFTER_MERGE = ['image.yml', 'pages.yml', 'android.yml'];
/** Воркфлоу с обязательными чеками: их запускаем на ветке после подтягивания `main`. */
export const CHECK_WORKFLOWS = ['ci.yml', 'security.yml'];

const OK = new Set(['success', 'neutral', 'skipped']);

/** Состояние одного обязательного чека по ПОСЛЕДНЕМУ прогону каждого из двух имён. */
export function checkState(name, runs) {
  const latest = (n) =>
    runs
      .filter((r) => r.name === n)
      .sort((a, b) => String(b.started_at ?? '').localeCompare(String(a.started_at ?? '')))[0];
  const found = [latest(name), latest(`Branch — ${name}`)].filter(Boolean);
  if (found.length === 0) return 'missing';
  if (found.some((r) => r.status !== 'completed')) return 'pending';
  if (found.some((r) => !OK.has(r.conclusion))) return 'failed';
  return found.some((r) => r.conclusion === 'success') ? 'passed' : 'failed';
}

/**
 * Решение по PR. `state` — mergeStateStatus, `behindBy` — на сколько коммитов `main`
 * впереди головы PR, `runs` — check runs головного коммита, `noUpdate` — не подтягивать
 * `main` (подметание подтягивает за прогон один PR, иначе каждое слияние запускало бы
 * полный CI на всех открытых PR сразу).
 */
export function decide({ state, behindBy, runs, required = REQUIRED_CHECKS, noUpdate = false }) {
  if (state === 'DIRTY') return { action: 'wait', reason: 'конфликт с main' };
  if (!['CLEAN', 'UNSTABLE', 'BEHIND'].includes(state))
    return { action: 'wait', reason: `mergeStateStatus=${state}` };
  // Чеки — раньше отставания: красный или недопроверенный PR подтягивать незачем, это
  // лишний полный прогон CI, а автору всё равно чинить.
  const bad = required
    .map((name) => ({ name, s: checkState(name, runs) }))
    .filter((c) => c.s !== 'passed');
  if (bad.length > 0)
    return { action: 'wait', reason: bad.map((c) => `${c.name}: ${c.s}`).join('; ') };
  if (behindBy > 0) {
    const reason = `main впереди на ${behindBy}`;
    return noUpdate
      ? { action: 'wait', reason: `${reason}, подтянется позже` }
      : { action: 'update', reason };
  }
  return { action: 'merge', reason: 'свежий main + PR, обязательные чеки зелёные' };
}

async function main() {
  const token = process.env.GH_TOKEN;
  const repo = process.env.REPO ?? '';
  const pr = Number(process.env.PR ?? 0);
  const state = process.env.STATE ?? '';
  const base = process.env.BASE ?? 'main';
  const noUpdate = process.env.NO_UPDATE === '1';
  const API = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  if (!token || !repo.includes('/') || !pr) {
    console.error('direct-merge: нет GH_TOKEN / REPO / PR — нечего делать');
    return;
  }
  const gh = async (path, init = {}) => {
    const r = await fetch(`${API}/repos/${repo}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        ...(init.body ? { 'content-type': 'application/json' } : {}),
      },
    });
    const text = await r.text();
    if (!r.ok)
      throw new Error(`${init.method ?? 'GET'} ${path}: ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const dispatch = (file, ref) =>
    gh(`/actions/workflows/${file}/dispatches`, { method: 'POST', body: JSON.stringify({ ref }) });

  const p = await gh(`/pulls/${pr}`);
  if (p.state !== 'open' || p.draft || p.base.ref !== base || p.head.repo?.full_name !== repo) {
    console.log(`PR #${pr}: не открыт, черновик, не в ${base} или из форка — пропускаю`);
    return;
  }
  const sha = p.head.sha;
  const cmp = await gh(`/compare/${encodeURIComponent(base)}...${sha}`);
  const runs = [];
  for (let page = 1; page <= 5; page++) {
    const r = await gh(`/commits/${sha}/check-runs?per_page=100&page=${page}`);
    runs.push(...r.check_runs);
    if (r.check_runs.length < 100) break;
  }
  const d = decide({ state, behindBy: cmp.behind_by, runs, noUpdate });
  console.log(`PR #${pr} @ ${sha.slice(0, 7)}: ${d.action} — ${d.reason}`);
  process.on('exit', () => console.log(`ACTION=${d.action}`));

  if (d.action === 'update') {
    await gh(`/pulls/${pr}/update-branch`, {
      method: 'PUT',
      body: JSON.stringify({ expected_head_sha: sha }),
    });
    // GitHub подтягивает асинхронно (202): запущенный раньше времени CI проверил бы
    // старую голову. Ждём новый головной коммит, до двух минут.
    let moved = false;
    for (let i = 0; i < 24 && !moved; i++) {
      await new Promise((ok) => setTimeout(ok, Number(process.env.POLL_MS ?? 5000)));
      moved = (await gh(`/pulls/${pr}`)).head.sha !== sha;
    }
    if (!moved) throw new Error(`PR #${pr}: голова не сменилась после подтягивания main`);
    for (const f of CHECK_WORKFLOWS) await dispatch(f, p.head.ref);
    console.log(`PR #${pr}: main подтянут, ${CHECK_WORKFLOWS.join(' и ')} запущены на ветке`);
  } else if (d.action === 'merge') {
    await gh(`/pulls/${pr}/merge`, {
      method: 'PUT',
      body: JSON.stringify({ merge_method: 'merge', sha }),
    });
    console.log(`PR #${pr} влит в ${base}`);
    for (const f of AFTER_MERGE) {
      // Один несработавший запуск не должен прятать остальные.
      await dispatch(f, base).catch((e) => console.error(`запуск ${f} не удался: ${e.message}`));
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`direct-merge: ${e.message}`);
    process.exit(1);
  });
}
