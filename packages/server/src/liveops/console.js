/* global document, Option, structuredClone, fetch, crypto, TextEncoder, location */
'use strict';
const byId = (id) => document.getElementById(id);
const root = '/admin/liveops/v1';
let access, token, current, version, safety;
const kinds = {
  announcement: 'Объявление',
  compensation: 'Компенсация',
  event: 'Событие',
  rotation: 'Ротация',
  feature: 'Видимость',
};
const phases = {
  draft: 'Черновик',
  review: 'На проверке',
  scheduled: 'В расписании',
  running: 'Активна',
  settling: 'Ожидание итогов',
  completed: 'Завершена',
  cancelled: 'Отменена',
  paused: 'Пауза',
};
const labels = {
  startsAt: 'Начало, UTC',
  endsAt: 'Конец, UTC',
  title: 'Заголовок',
  subject: 'Тема',
  body: 'Текст',
  audience: 'Аудитория',
  audienceRef: 'Список',
  pinned: 'Закрепить',
  action: 'Переход',
  perAccount: 'Варрантов на игрока',
  ceiling: 'Лимит',
  maxRecipients: 'Максимум получателей',
  condition: 'Условие',
  mapId: 'Карта',
  botFillPercent: 'Доля ботов, %',
  entryHours: 'Вход, ч',
  seriesId: 'Серия',
  key: 'Элемент',
  enabled: 'Включить',
  cohortPercent: 'Доля, %',
  planned: 'План',
  delivered: 'Доставлено',
  claimed: 'Получено',
  failed: 'Ошибок',
  reservedWarrants: 'Резерв',
  creditedWarrants: 'Зачислено',
  asOf: 'На момент',
};
const choices = {
  audience: ['staff_testers', 'all_players'],
  action: ['none', 'matches', 'mailbox'],
  condition: ['eligible_pvp_finish', 'eligible_pvp_win'],
  key: ['hub_event_tile', 'hub_news_pin'],
  mapId: ['ffa-20', 'ffa-50'],
};
function option(value, text) {
  return new Option(text, value);
}
for (const [kind, title] of Object.entries(kinds)) byId('kind').add(option(kind, title));
function template(kind) {
  const now = Date.now();
  const dates = {
    schemaVersion: 1,
    kind,
    startsAt: new Date(now).toISOString(),
    endsAt: new Date(now + 172800000).toISOString(),
  };
  const reward = { currency: 'warrants', perAccount: 50, maxRecipients: 20, ceiling: 1000 };
  const audience = 'staff_testers';
  const card = { title: { ru: '', en: '' }, body: { ru: '', en: '' }, audience };
  return {
    ...dates,
    ...{
      announcement: { ...card, pinned: false, action: 'none' },
      compensation: {
        subject: { ru: 'Компенсация', en: 'Compensation' },
        audienceRef: 'test_incident_20',
        reward,
      },
      event: {
        ...card,
        condition: 'eligible_pvp_finish',
        windowRule: 'created_and_joined',
        settleAfterEnd: true,
        oncePerAccount: true,
        reward,
      },
      rotation: {
        mapId: 'ffa-20',
        seriesId: 'test_ffa_20',
        speed: 12,
        botFillPercent: 35,
        entryHours: 96,
        appliesTo: 'new_matches',
      },
      feature: { key: 'hub_event_tile', enabled: true, cohortPercent: 20, audience },
    }[kind],
  };
}
function fields(obj, visit, parent = '') {
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value === 'object') fields(value, visit, key);
    else visit(obj, key, value, parent);
  }
}
let draft;
function edit(config) {
  draft = structuredClone(config);
  byId('review').replaceChildren();
  byId('actions').replaceChildren();
  byId('detail').hidden = false;
  byId('editor').hidden = false;
  byId('heading').textContent = current ? 'Новая ревизия' : 'Новая операция';
  byId('kind').value = config.kind;
  byId('fields').replaceChildren();
  fields(draft, (obj, name, value, parent) => {
    if (!labels[name] && !['ru', 'en'].includes(name)) return;
    const label = document.createElement('label');
    label.textContent = labels[name] || labels[parent] + ' · ' + name.toUpperCase();
    const values = choices[name] || (typeof value === 'boolean' ? ['true', 'false'] : null);
    const input = document.createElement(
      values ? 'select' : parent === 'body' ? 'textarea' : 'input',
    );
    if (values)
      for (const v of values) input.add(option(v, v === 'true' ? 'Да' : v === 'false' ? 'Нет' : v));
    if (typeof value === 'number') input.type = 'number';
    input.value = value;
    input.disabled = name === 'audienceRef';
    input.oninput = () => {
      obj[name] =
        typeof value === 'number'
          ? Number(input.value)
          : typeof value === 'boolean'
            ? input.value === 'true'
            : input.value;
    };
    label.append(input);
    byId('fields').append(label);
  });
}
async function request(path, method = 'GET', body, extra = {}) {
  const response = await fetch(root + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + token,
      ...(body ? { 'Content-Type': 'application/json', 'X-CSRF-Token': access.csrf } : {}),
      ...extra,
    },
    body: JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw Error(data.code || 'E_TEMPORARY');
  return data;
}
function handle(task) {
  return async () => {
    byId('status').textContent = '';
    const buttons = [...document.querySelectorAll('button')];
    buttons.forEach((el) => {
      el.disabled = true;
    });
    try {
      await task();
    } catch (e) {
      byId('status').textContent = e.message;
    } finally {
      buttons.forEach((el) => {
        el.disabled = false;
      });
    }
  };
}
function button(name, task, parent = 'actions') {
  const b = document.createElement('button');
  b.textContent = name;
  b.onclick = handle(task);
  byId(parent).append(b);
  return b;
}
async function mutate(action, extra = {}) {
  const reason = byId('why').value.trim();
  if (!reason) throw Error('Укажите причину действия');
  const global = ['freeze', 'unfreeze'].includes(action);
  const id = global ? 'safety' : current?.summary.id || '';
  const rev = global ? safety.version : version;
  const path = global
    ? '/safety/' + action
    : '/operations' + (id ? '/' + id + (action === 'revise' ? '' : '/' + action) : '');
  const body = { reason, ...extra },
    key = crypto.randomUUID();
  const headers = { 'Idempotency-Key': key };
  if (rev) headers['If-Match'] = JSON.stringify(String(rev));
  if (['approve', 'resume', 'cancel', 'unfreeze'].includes(action)) {
    const command = { actor: access.role, action, id, version: rev, body, key };
    const bytes = new TextEncoder().encode(
      JSON.stringify(command, (_, item) =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? Object.fromEntries(
              Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
            )
          : item,
      ),
    );
    const digest = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), (b) =>
      b.toString(16).padStart(2, '0'),
    ).join('');
    const second = byId('confirm').value.trim();
    byId('confirm').value = '';
    headers['X-Approval-Proof'] = (
      await request('/proof', 'POST', { digest }, { 'X-Pilot-Confirm': second })
    ).proof;
  }
  const send = () => request(path, action === 'revise' ? 'PUT' : 'POST', body, headers);
  // One transport retry preserves both the key and the original approval.
  const result = await send().catch((error) => {
    if (error instanceof TypeError) return send();
    throw error;
  });
  await reload();
  if (!global) await select(result.summary?.id || id);
}
function row(text) {
  const p = document.createElement('p');
  p.textContent = text;
  byId('review').append(p);
}
async function select(id) {
  current = await request('/operations/' + id);
  const { summary, config, preview } = current;
  version = summary.version;
  byId('detail').hidden = false;
  byId('editor').hidden = true;
  byId('heading').textContent =
    kinds[config.kind] + ' · ' + phases[summary.state] + ' · v' + summary.revision;
  byId('actions').replaceChildren();
  byId('review').replaceChildren();
  const meta = document.createElement('details');
  const caption = document.createElement('summary');
  caption.textContent = 'Данные операции';
  meta.append(caption);
  if (current.hidden) row('Показ остановлен');
  if (current.pauseScope)
    row(current.pauseScope === 'all' ? 'Все действия остановлены' : 'Выдача приостановлена');
  if (preview) {
    row(
      'Получателей — ' + preview.audience.count + ' · До ' + preview.maximumWarrants + ' Варрантов',
    );
    if (summary.state === 'review')
      row('Утвердить до ' + new Date(preview.expiresAt).toLocaleString('ru'));
    if (summary.state === 'review') row('Контрольная сумма — ' + preview.digest);
  }
  for (const value of [id, preview?.digest].filter(Boolean)) {
    const line = document.createElement('p');
    line.textContent = value;
    meta.append(line);
  }
  fields(config, (_, k, v, parent) => {
    if (!labels[k] && !['ru', 'en'].includes(k)) return;
    const line = document.createElement('p');
    const name = document.createElement('span');
    name.textContent = labels[k] || labels[parent] + ' · ' + k.toUpperCase();
    line.append(name, document.createTextNode(String(v)));
    line.className = 'property';
    if (access.role === 'auditor') meta.append(line);
    else byId('review').append(line);
  });
  const role = access.role,
    state = summary.state;
  if (role === 'editor' && ['draft', 'review'].includes(state)) {
    button('Изменить', () => edit(config));
    button('Рассчитать', () => mutate('preview'));
  }
  if (role === 'publisher') {
    if (state === 'review')
      button('Утвердить', () =>
        mutate('approve', { previewId: preview.id, digest: preview.digest }),
      );
    if (state === 'paused' || current.hidden) button('Возобновить', () => mutate('resume'));
    if (['draft', 'review', 'paused', 'scheduled'].includes(state))
      button('Отменить', () => mutate('cancel'));
  }
  if (role === 'responder' && ['running', 'scheduled', 'settling', 'paused'].includes(state)) {
    button('Пауза', () => mutate('pause'));
    if (config.reward) button('Остановить выдачу', () => mutate('pause', { scope: 'grants' }));
    if (config.title) button('Скрыть', () => mutate('pause', { scope: 'display' }));
  }
  if (role === 'auditor') {
    const report = await request('/operations/' + id + '/report');
    const metrics = document.createElement('div');
    metrics.className = 'metrics';
    for (const [key, value] of Object.entries(report)) {
      if (key === 'asOf') continue;
      const item = document.createElement('div');
      const figure = document.createElement('b');
      figure.textContent = value;
      item.append(labels[key], figure);
      metrics.append(item);
    }
    byId('review').append(metrics, meta);
    row('История операций');
    const audit = await request('/operations/' + id + '/audit');
    for (const item of audit.items)
      row([item.at, item.actorRef, item.action, item.outcome].join(' · '));
  }
  if (role !== 'auditor') byId('review').append(meta);
  byId('detail').scrollIntoView({ block: 'nearest' });
}
async function reload() {
  const role = access.role;
  byId('role').textContent = role + ' · ' + access.caseId;
  byId('why').parentElement.hidden = ['reader', 'auditor'].includes(role);
  byId('new').hidden = role !== 'editor';
  byId('second').hidden = !['security_owner', 'publisher'].includes(role);
  byId('safety').replaceChildren();
  if (['security_owner', 'responder'].includes(role)) {
    safety = await request('/safety');
    byId('safety').textContent = safety.frozen ? 'Общий запрет активен' : 'Общий запрет снят';
    if (role === 'responder' && !safety.frozen)
      button('Остановить всё', () => mutate('freeze'), 'safety');
    if (role === 'security_owner' && safety.frozen)
      button('Снять запрет', () => mutate('unfreeze', { caseId: access.caseId }), 'safety');
  }
  await loadPage();
}
async function loadPage(cursor, previous = []) {
  const { items, next } = await request('/operations' + (cursor ? '?cursor=' + cursor : ''));
  byId('list').replaceChildren();
  if (!items.length) byId('list').textContent = 'Операций пока нет';
  for (const item of items) {
    const b = button(kinds[item.kind] + ' · ' + phases[item.state], () => select(item.id), 'list');
    const tag = document.createElement('small');
    tag.textContent = item.id.slice(3, 11) + ' · ' + new Date(item.updatedAt).toLocaleString('ru');
    b.append(tag);
  }
  if (previous.length)
    button('← Назад', () => loadPage(previous.at(-1), previous.slice(0, -1)), 'list');
  if (next) button('Далее →', () => loadPage(next, [...previous, cursor]), 'list');
}
byId('signin').onclick = handle(async () => {
  token = byId('token').value.trim();
  byId('token').value = '';
  access = await request('/session');
  await reload();
  byId('login').hidden = true;
  byId('desk').hidden = false;
});
byId('new').onclick = () => {
  current = undefined;
  version = undefined;
  edit(template('announcement'));
};
byId('kind').onchange = () => edit(template(byId('kind').value));
byId('save').onclick = handle(() =>
  mutate(
    current ? 'revise' : 'create',
    current ? { operation: draft } : { operation: draft, caseId: access.caseId },
  ),
);
byId('logout').onclick = () => location.reload();
byId('refresh').onclick = handle(async () => {
  await reload();
  if (current) await select(current.summary.id);
});
