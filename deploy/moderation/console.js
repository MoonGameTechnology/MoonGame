/* global document, FormData */
const el = (id) => document.getElementById(id);
const labels = {
  abuse: 'Общение',
  callsign: 'Позывной',
  cheating: 'Нечестная игра',
  other: 'Другое',
  new: 'Новая',
  review: 'В работе',
  upheld: 'Подтверждена',
  dismissed: 'Отклонена',
  session: 'Общий чат',
  dm: 'Личное сообщение',
  coalition: 'Коалиция',
  submit: 'Подана',
  claim: 'Взята в работу',
  release: 'Возвращена в очередь',
  revoked: 'Назначение отозвано',
  player: 'Игрок',
  measure: 'Назначена игровая мера',
  'take-review': 'Дело передано на пересмотр',
  overturn: 'Решение отменено после пересмотра',
  withdrawn: 'Мера снята',
  none: 'Без игровой меры',
  warning: 'Предупреждение',
  mute1h: 'Ограничить чат на 1 час',
  mute24h: 'Ограничить чат на 24 часа',
};
let token = '',
  offset = 0,
  view = 0;
const date = (t) => new Date(t).toLocaleString('ru');
const status = (msg) => {
  el('status').textContent = msg;
};
function signedOut() {
  view++;
  token = '';
  el('workspace').hidden = true;
  el('detail').replaceChildren();
  el('detail').hidden = true;
  el('queue').replaceChildren();
  el('login').hidden = false;
  el('login').reset();
}
async function call(url, data) {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: 'Bearer ' + token } : {}),
    },
    body: JSON.stringify(data),
    cache: 'no-store',
  });
  if (!res.ok) {
    if (res.status === 401) signedOut();
    throw Error(
      {
        401: 'Проверьте данные входа или войдите снова.',
        403: 'Нет доступа к делу.',
        409: 'Другой модератор уже изменил дело. Обновите очередь.',
        429: 'Слишком много попыток. Повторите позже.',
      }[res.status] ?? 'Запрос не выполнен.',
    );
  }
  return res.json();
}
function run(task) {
  return async (event) => {
    event?.preventDefault();
    try {
      status('');
      await task(event);
    } catch (e) {
      status(e.message);
    }
  };
}
function text(tag, value) {
  const node = document.createElement(tag);
  node.textContent = value;
  return node;
}
function button(label, task) {
  const b = text('button', label);
  b.type = 'button';
  b.onclick = run(task);
  return b;
}
async function list() {
  const generation = ++view;
  el('detail').hidden = true;
  el('detail').replaceChildren();
  el('queue').replaceChildren();
  const { reports } = await call('/queue', { state: el('filter').value, offset });
  if (generation !== view) return;
  if (!reports.length) el('queue').append(text('p', 'Жалоб нет.'));
  for (const row of reports) {
    const item = text('div', '');
    item.className = 'row';
    item.append(
      text(
        'span',
        row.nick +
          ' · ' +
          labels[row.reason] +
          ' · ' +
          date(row.created) +
          (row.related > 1 ? ' · Заявителей по этому эпизоду: ' + row.related : ''),
      ),
      button(
        row.state === 'new' ? 'Взять в работу' : !row.owner ? 'Взять на пересмотр' : 'Открыть',
        async () => {
          if (row.state === 'upheld' && !row.owner) {
            await call('/act', { id: row.id, version: row.version, action: 'take-review' });
            await list();
          }
          if (row.state === 'new') {
            await call('/act', { id: row.id, version: row.version, action: 'claim' });
            el('filter').value = 'review';
            offset = 0;
            await list();
          }
          await openCase(row.id);
        },
      ),
    );
    el('queue').append(item);
  }
  el('prev').disabled = offset === 0;
  el('next').disabled = reports.length < 25;
}
async function openCase(id) {
  const generation = ++view,
    c = await call('/case', { id });
  if (generation !== view) return;
  const root = el('detail');
  root.replaceChildren(
    text('h2', c.nick + ' · ' + labels[c.reason]),
    text('small', 'Дело № ' + c.id),
    text('p', 'Матч ' + c.match + ' · ' + date(c.created) + ' · ' + labels[c.state]),
  );
  if (c.detail) root.append(text('h3', 'Описание заявителя'), text('p', c.detail));
  if (c.evidence)
    root.append(
      text('h3', labels[c.evidence.channel]),
      text('blockquote', c.evidence.text),
      text('small', 'ID ' + c.evidence.id),
    );
  if (c.decision) root.append(text('h3', 'Основание решения'), text('p', c.decision));
  if (c.measure && c.measure !== 'none')
    root.append(
      text(
        'p',
        labels[c.measure] + ' · ' + (c.delivered ? 'Доставлено в игру' : 'Ожидает доставки'),
      ),
    );
  if (c.appeal_note) root.append(text('h3', 'Основание пересмотра'), text('p', c.appeal_note));
  if (c.state === 'upheld') {
    const note = document.createElement('textarea');
    note.maxLength = 500;
    const label = text('label', 'Основание отмены решения');
    label.append(note);
    root.append(
      label,
      button('Отменить решение по итогам пересмотра', async () => {
        if (!note.value.trim()) {
          note.focus();
          status('Укажите основание пересмотра.');
          return;
        }
        await call('/act', { id, version: c.version, action: 'overturn', note: note.value.trim() });
        await list();
        status('Результат пересмотра сохранён.');
      }),
    );
  }
  if (c.state === 'review') {
    const choice = document.createElement('select'),
      wrap = text('label', 'Мера при подтверждении');
    for (const value of [
      'none',
      'warning',
      ...(c.reason === 'abuse' && c.evidence ? ['mute1h', 'mute24h'] : []),
    ]) {
      const opt = text('option', labels[value]);
      opt.value = value;
      choice.append(opt);
    }
    wrap.append(choice);
    root.append(wrap);
    const field = text('label', 'Основание решения');
    const note = document.createElement('textarea');
    note.maxLength = 500;
    field.append(note);
    root.append(field);
    for (const [action, label] of [
      ['upheld', 'Подтвердить'],
      ['dismissed', 'Отклонить'],
      ['release', 'Вернуть в очередь'],
    ]) {
      root.append(
        button(label, async () => {
          if (action !== 'release' && !note.value.trim()) {
            note.focus();
            status('Укажите основание решения.');
            return;
          }
          await call('/act', {
            id,
            version: c.version,
            action,
            measure: action === 'upheld' ? choice.value : 'none',
            note: action === 'release' ? '' : note.value.trim(),
          });
          await list();
          status('Решение сохранено.');
        }),
      );
    }
  }
  root.append(text('h3', 'История дела'));
  for (const e of c.events)
    root.append(
      text(
        'p',
        date(e.at) + ' · ' + (labels[e.actor] ?? e.actor) + ' · ' + (labels[e.event] ?? e.event),
      ),
    );
  root.hidden = false;
  root.scrollIntoView({ block: 'start' });
}
el('login').onsubmit = run(async () => {
  const input = Object.fromEntries(new FormData(el('login')));
  ({ token } = await call('/login', input));
  el('login').reset();
  el('login').hidden = true;
  el('workspace').hidden = false;
  offset = 0;
  await list();
});
el('lookup').onsubmit = run(async () => {
  await openCase(new FormData(el('lookup')).get('id').trim());
});
el('filter').onchange = run(async () => {
  offset = 0;
  await list();
});
el('refresh').onclick = run(list);
el('prev').onclick = run(async () => {
  offset = Math.max(0, offset - 25);
  await list();
});
el('next').onclick = run(async () => {
  offset += 25;
  await list();
});
el('logout').onclick = run(async () => {
  try {
    await call('/logout', {});
  } finally {
    signedOut();
  }
});
