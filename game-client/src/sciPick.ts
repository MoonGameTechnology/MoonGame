import { collectionArt } from './collectionArt';
import { scientistProgress, type ScientistShelf } from './scientistStock';
/**
 * Выбор совета учёных — двое научных руководителей, которых игрок посвящает перед
 * партией (GDD §5.2, REFM-18).
 *
 * Это «посвящение на старте»: выбор снимается в матч снимком и внутри матча уже
 * неизменен. Поэтому окно показывает ВЛИЯНИЕ каждого кандидата заранее — какую ветку
 * дерева технологий он открывает и какие узлы расгейчивает, — чтобы первый постоянный
 * выбор новичка не был выбором вслепую.
 *
 * Сам список выбранных (`setupScientists`) принадлежит сетапу и живёт у хоста: его
 * читает старт матча. Модуль берёт его хуками `chosen()`/`setChosen()`.
 *
 * Форма REFM: разметка чистая и тестируемая (`sciInfluenceText`, `sciPickBodyHtml`),
 * DOM трогает только `initSciPick(host)`.
 */
import type { GameData } from '../../packages/shared-core/src/index';
import { t, tData } from '../../localization/runtime';
import { esc } from './format';

/** Сколько руководителей входит в совет. Больше двух посвятить нельзя. */
export const COUNCIL_SIZE = 2;

/** Что этот кандидат открывает игроку — одной строкой. Генералист не привязан к ветке;
 *  у остальных перечисляем технологии их ветки, которые без учёного просто закрыты
 *  (`has_scientist`), — это и есть влияние, которое игрок просил показать заранее. Узел,
 *  запертый на учёного по имени (линия Наместника, BAL-19), открывает только он. */
export function sciInfluenceText(
  id: string,
  data: GameData,
  branchLabel: (branch: string) => string,
): string {
  const def = data.scientists[id];
  if (!def) return '';
  const opensFor = (branch: string | undefined) =>
    Object.values(data.technologies)
      .filter((td) =>
        (td.conditions ?? []).some(
          (c) =>
            c.type === 'has_scientist' &&
            (c.scientist !== undefined ? c.scientist === id : td.branch === branch),
        ),
      )
      .map((td) => tData(td.name));
  if (!def.branch) {
    const own = opensFor(undefined);
    return own.length ? t('scipick.opens-own', { list: own.join(', ') }) : t('scipick.generalist');
  }
  const opens = opensFor(def.branch);
  const br = branchLabel(def.branch);
  return opens.length
    ? t('scipick.opens', { br, list: opens.join(', ') })
    : t('scipick.focus', { br });
}

/** Тело окна: два слота совета (пустые зовут выбрать), предупреждение о
 *  необратимости, ростер кандидатов и кнопка подтверждения. Чистая функция от того,
 *  кто уже выбран. */
export function sciPickBodyHtml(
  chosen: readonly string[],
  data: GameData,
  branchLabel: (branch: string) => string,
  shelf?: ScientistShelf,
): string {
  // While the account is unavailable only the guaranteed starter may be selected online.
  const stock = typeof shelf === 'object' ? shelf : undefined;
  const notice = shelf === 'loading' ? `<p role="status">${esc(t('seatpick.loading'))}</p>`
    : typeof shelf === 'string' ? `<p role="status">${esc(t('arsenal.scientist.failed'))} <button type="button" class="sp-retry">${esc(t('arsenal.retry'))}</button></p>` : '';
  const influence = (id: string): string => sciInfluenceText(id, data, branchLabel);
  const slots = Array.from({ length: COUNCIL_SIZE }, (_, i) => {
    const id = chosen[i];
    if (!id) {
      return `<div class="sp-slot empty"><div class="sp-plus">＋</div><div class="sp-hint">${t('scipick.pick')}</div></div>`;
    }
    const def = data.scientists[id];
    return (
      `<div class="sp-slot filled"><button class="sp-rm btn-x" data-sprm="${i}" title="${t('ping.remove')}">✕</button>` +
      `<div class="sp-sn">${collectionArt('scientist', id)}<span>${esc(tData(def?.name ?? id))}</span></div></div>`
    );
  }).join('');
  const unlockedCards: string[] = [];
  const lockedCards: string[] = [];
  for (const id of Object.keys(data.scientists)) {
    const def = data.scientists[id]!;
    const placed = chosen.includes(id);
    // Занятый совет гасит остальных: перебрать нельзя, сначала освободи слот.
    const progress = stock && scientistProgress(stock, id);
    const locked = !!shelf && (stock ? !progress?.unlocked : id !== 'overseer');
    const dis = placed || chosen.length >= COUNCIL_SIZE || locked;
    const status = placed ? '<span class="sp-tick">✓</span>'
      : shelf && !dis ? `<span class="sp-available">${t('tech.state.open')}</span>` : '';
    const cards = locked ? lockedCards : unlockedCards;
    cards.push(
      `<button class="sp-card${shelf && !dis ? ' available' : ''}${placed ? ' picked' : ''}" data-spadd="${id}"${dis ? ' disabled' : ''}>` +
      `<div class="sp-cn">${collectionArt('scientist', id)}<span class="sp-name">${esc(tData(def.name))}</span>${status}</div>` +
      `<div class="sp-inf">${esc(influence(id))}${shelf && def.branch ? ' · ' + t('collection.research') : ''}${locked && progress ? ' · ' + t('collection.shards', { n: progress.have }) + '/' + progress.cost : ''}</div></button>`
    );
  }
  const roster = unlockedCards.concat(lockedCards).join('');
  const ready = chosen.length >= (shelf ? 1 : COUNCIL_SIZE);
  // Полный совет гасит весь ростер — подпись говорит почему и как взять другого (UIX-15.2).
  return (
    `<div class="sp-scroll"><div class="sp-slots">${slots}</div>` +
    `<div class="sp-warn">${t(shelf ? 'collection.scientist.note' : 'scipick.note')}</div>` +
    notice + `<div class="sp-heading" data-full="${esc(t('scipick.full'))}"><div class="sp-h">${t(chosen.length >= COUNCIL_SIZE ? 'scipick.full' : 'scipick.candidates')}</div></div>` +
    `<div class="sp-roster">${roster}</div></div>` +
    `<button class="sp-go" id="sp-go"${ready ? '' : ' disabled'}>${ready ? t('scipick.confirm') : t(shelf ? 'scipick.pick' : 'scipick.need-two')}</button>`
  );
}

/** Строка совета НА экране настройки: кого посвятили и вход в окно (REFM-126.1).
 *  Окно открывается только с этой строки: рекомендованная пара уже стоит, и экран
 *  настройки не заставляет проходить окно ради выбора, который игрок не менял. Закрыть
 *  окно можно и Back'ом мимо запертого подтверждения, поэтому неполный совет строка
 *  помечает: пустой совет не должен выглядеть как полный. */
export function sciCouncilRowHtml(chosen: readonly string[], data: GameData, size = COUNCIL_SIZE): string {
  // `tData`, а не `t`: в каталоге лежит АНГЛИЙСКОЕ имя (`'Void Admiral'`), а перевод —
  // под слагом `data.void-admiral`. `t()` на имени промахивался и отдавал его как есть,
  // поэтому строка совета показывала «Void Admiral» рядом с карточкой «Космоадмирал» —
  // та рисовалась через `tData` с самого начала. Остаток CONV-12b, ставший заметным на
  // шести учёных (BAL-13).
  const names = chosen.map((id) => esc(tData(data.scientists[id]?.name ?? id)));
  const full = names.length >= size;
  return (
    `<button class="scouncil${full ? '' : ' partial'}" type="button" data-council="open">` +
    `<span class="sc-h">${t('setup.council.label')}</span>` +
    `<span class="sc-n">${names.length ? names.join(' · ') : t('setup.council.empty')}</span>` +
    `<span class="sc-go">${t('setup.council.change')}</span></button>`
  );
}

/** Что окно берёт у экрана настройки матча. */
export interface SciPickHost {
  /** Окно (`#scipick`) — показывается и слушает клики здесь. */
  root(): HTMLElement;
  /** Контейнер тела (`#scipickbody`) — в него кладётся разметка. */
  body(): HTMLElement;
  /** Игровые данные (учёные + дерево технологий). */
  data(): GameData;
  /** Подпись ветки — словарь дерева технологий, общий с его экраном. */
  branchLabel(branch: string): string;
  /** Выбранный совет — им владеет сетап, его читает старт матча. */
  stock?(): ScientistShelf | undefined;
  retry?(): void;
  chosen(): string[];
  setChosen(ids: string[]): void;
}

/** Собрать окно. `open()` зовёт строка совета на экране настройки. */
export function initSciPick(host: SciPickHost): { open: () => void; render: () => void } {
  const render = (): void => {
    const body = host.body();
    const top = body.querySelector?.('.sp-scroll')?.scrollTop;
    body.innerHTML = sciPickBodyHtml(host.chosen(), host.data(), host.branchLabel, host.stock?.());
    if (top) body.querySelector('.sp-scroll')!.scrollTop = top;
  };

  host.root().addEventListener('click', (e) => {
    const tg = e.target as HTMLElement;
    // «Закрыть» возвращает на экран настройки. Раньше окно открывалось первым и эта
    // кнопка уводила из настройки целиком; теперь окно — шаг внутри экрана.
    if (tg.closest('.sp-retry')) {
      host.retry?.();
      render();
      return;
    }
    if (tg.closest('.sp-cancel')) {
      host.root().classList.remove('show');
      return;
    }
    const add = tg.closest('[data-spadd]') as HTMLElement | null;
    if (add && !add.hasAttribute('disabled')) {
      const id = add.dataset.spadd ?? '';
      const chosen = host.chosen();
      if (id && !chosen.includes(id) && chosen.length < COUNCIL_SIZE) {
        host.setChosen([...chosen, id]);
      }
      render();
      return;
    }
    const rm = tg.closest('[data-sprm]') as HTMLElement | null;
    if (rm) {
      const chosen = [...host.chosen()];
      chosen.splice(Number(rm.dataset.sprm), 1);
      host.setChosen(chosen);
      render();
      return;
    }
    if (tg.id === 'sp-go' && host.chosen().length >= (host.stock?.() ? 1 : COUNCIL_SIZE)) {
      host.root().classList.remove('show');
    }
  });

  return {
    open: () => {
      host.root().classList.add('show');
      render();
    },
    render,
  };
}
