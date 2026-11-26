#!/usr/bin/env node
// Вливает PR в `main` без merge queue и без CI на PR (решения владельца 2026-11-26).
//
// ПОЧЕМУ ТАК. Репозиторий приватный на бесплатном тарифе: очереди нет, минут Actions 2000 в
// месяц, а один push в PR тратил ~95 минут. Поэтому `CI` и `Security scan` идут дважды в
// неделю по расписанию, а тесты на PR гоняет pre-push хук (`pnpm run check`), который ещё и
// отказывает в пуше ветки без свежего `origin/main`. Значит, хук проверил ровно связку
// «свежий main + PR», если PR не отстал. Этот скрипт и следит, чтобы не отстал.
//
// РЕШЕНИЕ (`decide`):
//   wait   — конфликт, черновик, недосчитанное состояние или правило ветки;
//   behind — `main` ушёл вперёд: НЕ вливаем, пишем в PR «подтяни main». Агент подписан на
//            свой PR, комментарий его будит; он подтягивает `main`, хук гоняет гейт на новой
//            связке, push будит авто-мерж снова;
//   leak   — Gitleaks нашёл секрет в дереве PR: не вливаем, пишем в PR;
//   merge  — вливаем merge-коммитом с `sha` (запушили после чтения — GitHub откажет).
// Слияния идут по одному: у `automerge.yml` одна concurrency-группа на все PR, поэтому два
// PR не вольются на один и тот же `main`.
//
//   node .github/scripts/direct-merge.mjs
//
// Env: GH_TOKEN, REPO=owner/name, PR=<номер>, STATE=<mergeStateStatus>, BASE=<ветка по
// умолчанию>. Gitleaks — тот же образ по дайджесту, что в security.yml; нужен docker.

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const GITLEAKS =
  'zricethezav/gitleaks@sha256:75bdb2b2f4db213cde0b8295f13a88d6b333091bbfbf3012a4e083d00d31caba';
export const MARKER = '<!-- void-automerge-why -->';

/** Состояния, в которых GitHub сам дал бы влить PR. */
const MERGEABLE = new Set(['CLEAN', 'UNSTABLE', 'BEHIND', 'HAS_HOOKS']);

/** `leak` — null, пока Gitleaks не запускали (его зовут, только если остальное готово). */
export function decide({ state, behindBy, leak = null }) {
  if (state === 'DIRTY') return { action: 'wait', reason: 'конфликт с `main`' };
  if (!MERGEABLE.has(state)) return { action: 'wait', reason: `mergeStateStatus=${state}` };
  if (behindBy > 0) return { action: 'behind', reason: `\`main\` впереди на ${behindBy}` };
  if (leak === true) return { action: 'leak', reason: 'Gitleaks нашёл секрет в дереве PR' };
  if (leak === null) return { action: 'scan', reason: 'нужен Gitleaks' };
  return { action: 'merge', reason: 'свежий `main` + PR, секретов нет' };
}

/** Текст комментария в PR для исхода, который ждёт автора; null — комментировать нечего. */
export function comment(d, sha) {
  const head = `${MARKER}\n### 🚦 Авто-мерж\n\n`;
  const at = `\n\n_Проверено на \`${sha.slice(0, 7)}\`._`;
  if (d.action === 'behind')
    return (
      head +
      `⏸ ${d.reason}. PR вливается только поверх свежего \`main\`: подтяни его ` +
      '(`git fetch origin main && git merge origin/main`) и запушь — pre-push хук прогонит ' +
      'гейт на новой связке, и PR вольётся сам.' +
      at
    );
  if (d.action === 'leak')
    return (
      head +
      `⛔ ${d.reason}. Убери его из ветки и смени (ротируй) сам секрет; известный публичный ` +
      'фикстур — в `.gitleaks.toml` с обоснованием. Отчёт — в логе прогона авто-мержа.' +
      at
    );
  if (d.action === 'wait' && d.reason.startsWith('конфликт'))
    return head + `⏸ ${d.reason}: подтяни \`main\`, разреши конфликт и запушь.` + at;
  if (d.action === 'wait')
    return (
      head +
      `⏸ ${d.reason}. Обычно это правило ветки (ruleset ждёт чеков, которых на PR больше ` +
      'нет, или ревью) — Settings → Rules для `main`.' +
      at
    );
  return null;
}

async function main() {
  const token = process.env.GH_TOKEN;
  const repo = process.env.REPO ?? '';
  const pr = Number(process.env.PR ?? 0);
  const state = process.env.STATE ?? '';
  const base = process.env.BASE ?? 'main';
  const API = process.env.GITHUB_API_URL ?? 'https://api.github.com';
  if (!token || !repo.includes('/') || !pr) {
    console.error('direct-merge: нет GH_TOKEN / REPO / PR — нечего делать');
    return;
  }
  const headers = {
    authorization: `Bearer ${token}`,
    accept: 'application/vnd.github+json',
    'x-github-api-version': '2022-11-28',
  };
  const gh = async (path, init = {}) => {
    const r = await fetch(`${API}/repos/${repo}${path}`, {
      ...init,
      headers: { ...headers, ...(init.body ? { 'content-type': 'application/json' } : {}) },
    });
    const text = await r.text();
    if (!r.ok)
      throw new Error(`${init.method ?? 'GET'} ${path}: ${r.status} ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  // Один sticky-комментарий на PR (маркер прежнего комментария «почему не вливается»). Тот же
  // текст не переписываем — правка будит подписанного агента впустую.
  const say = async (body) => {
    const list = await gh(`/issues/${pr}/comments?per_page=100`);
    const mine = list.find((c) => c.body?.startsWith(MARKER));
    if (mine?.body === body) return;
    if (mine)
      await gh(`/issues/comments/${mine.id}`, { method: 'PATCH', body: JSON.stringify({ body }) });
    else await gh(`/issues/${pr}/comments`, { method: 'POST', body: JSON.stringify({ body }) });
  };

  const p = await gh(`/pulls/${pr}`);
  if (p.state !== 'open' || p.draft || p.base.ref !== base || p.head.repo?.full_name !== repo) {
    console.log(`PR #${pr}: не открыт, черновик, не в ${base} или из форка — пропускаю`);
    return;
  }
  const sha = p.head.sha;
  const cmp = await gh(`/compare/${encodeURIComponent(base)}...${sha}`);
  let d = decide({ state, behindBy: cmp.behind_by });
  if (d.action === 'scan') {
    // Дерево PR — архивом по API: ни git-истории, ни исполнения кода PR, только чтение
    // файлов сканером. Конфиг `.gitleaks.toml` берётся из дерева PR, как в security.yml.
    const dir = mkdtempSync(join(tmpdir(), 'pr-'));
    try {
      const r = await fetch(`${API}/repos/${repo}/tarball/${sha}`, { headers });
      if (!r.ok) throw new Error(`tarball ${sha}: ${r.status}`);
      writeFileSync(join(dir, 'pr.tgz'), Buffer.from(await r.arrayBuffer()));
      const src = join(dir, 'src');
      mkdirSync(src);
      execFileSync('tar', ['xzf', join(dir, 'pr.tgz'), '-C', src, '--strip-components=1']);
      let rc = 0;
      try {
        execFileSync(
          'docker',
          [
            'run',
            '--rm',
            '-v',
            `${src}:/src:ro`,
            '-w',
            '/src',
            GITLEAKS,
            'detect',
            '--source=/src',
            '--no-git',
            '--redact',
            '--no-banner',
          ],
          { stdio: 'inherit' },
        );
      } catch (e) {
        rc = e.status ?? -1;
      }
      // 1 — находка; любой другой ненулевой код — сбой скана, и это не «чисто» (fail-secure).
      if (rc !== 0 && rc !== 1) throw new Error(`gitleaks: сбой скана, код ${rc}`);
      d = decide({ state, behindBy: cmp.behind_by, leak: rc === 1 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  console.log(`PR #${pr} @ ${sha.slice(0, 7)}: ${d.action} — ${d.reason}`);
  if (d.action === 'merge') {
    await gh(`/pulls/${pr}/merge`, {
      method: 'PUT',
      body: JSON.stringify({ merge_method: 'merge', sha }),
    });
    console.log(`PR #${pr} влит в ${base}`);
    return;
  }
  const body = comment(d, sha);
  if (body) await say(body);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`direct-merge: ${e.message}`);
    process.exit(1);
  });
}
