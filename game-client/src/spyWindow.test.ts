/**
 * Окно «Шпионаж» (заказ владельца 2026-11-10): список шпионов, карточки заданий, выбор мира
 * на карте и вопрос «Да / Нет». Страница — заглушки элементов, как у окна дипломатии.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasKey, LOCALE, t } from '../../localization/runtime';
import {
  SPY_LINES,
  SPY_MAX_RANK,
  SPY_OP_COST,
  SPY_OP_MICRO,
  type Action,
  type GameState,
} from '../../packages/shared-core/src/index';
import { SPY_ABILITY_RANKS } from '../../decisions/spyRanks';
import { SPY_CALLSIGNS, type SpyRecordView } from '../../decisions/spyRoster';
import { SPY_TASKS } from '../../decisions/spyTasks';
import { newGame, START_CANDIDATES } from './game';

interface El {
  id: string;
  innerHTML: string;
  classes: Set<string>;
  classList: {
    add(c: string): void;
    remove(c: string): void;
    toggle(c: string, on?: boolean): void;
  };
  style: Record<string, string>;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  fire(type: string, ev?: unknown): void;
  click(): void;
  querySelectorAll(sel: string): unknown[];
}

let page: Map<string, El>;
/** Слушатели клавиш документа (цифры 1–8 окна заданий). */
let keys: Array<(ev: unknown) => void>;
const key = (code: string, mods: Record<string, boolean> = {}): boolean => {
  let prevented = false;
  for (const fn of keys)
    fn({ code, ctrlKey: false, altKey: false, metaKey: false, repeat: false, target: null, ...mods, preventDefault: () => (prevented = true) });
  return prevented;
};
function stub(id: string): El {
  const on = new Map<string, Array<(ev: unknown) => void>>();
  const el: El = {
    id,
    innerHTML: '',
    classes: new Set(),
    classList: {
      add: (c) => void el.classes.add(c),
      remove: (c) => void el.classes.delete(c),
      toggle: (c, v = !el.classes.has(c)) => void (v ? el.classes.add(c) : el.classes.delete(c)),
    },
    style: {},
    addEventListener: (type, fn) => void on.set(type, [...(on.get(type) ?? []), fn]),
    fire: (type, ev = {}) => {
      for (const fn of on.get(type) ?? []) fn(ev);
    },
    click: () => el.fire('click', { target: { id: '', closest: () => null } }),
    querySelectorAll: () => [],
  };
  return el;
}
const el = (id: string): El => {
  if (!page.has(id)) page.set(id, stub(id));
  return page.get(id)!;
};
const tap = (root: string, hits: Record<string, Record<string, string>>): void =>
  el(root).fire('click', {
    target: { id: '', closest: (sel: string) => (sel in hits ? { dataset: hits[sel]! } : null) },
  });

function stubPage(): void {
  page = new Map();
  keys = [];
  vi.stubGlobal('document', {
    getElementById: el,
    querySelector: () => null,
    addEventListener: (type: string, fn: (ev: unknown) => void) => void (type === 'keydown' && keys.push(fn)),
  });
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  vi.stubGlobal('location', { pathname: '/', href: '' });
  vi.stubGlobal('__PLAYER_BUILD__', false);
}
beforeAll(async () => {
  stubPage();
  await import('./spyWindow');
  vi.unstubAllGlobals();
}, 60_000);
beforeEach(stubPage);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.doUnmock('./worldCard');
});

async function boot(spies: SpyRecordView[], opts?: { fog?: boolean }) {
  vi.resetModules();
  // Шанс считает карточка мира по туману; здесь он — база ядра.
  vi.doMock('./worldCard', () => ({ spyOddsFor: () => ({ success: 0.6, risk: 0.35 }) }));
  const win = await import('./spyWindow');
  const s = newGame({
    seats: [
      { id: 'p1', name: 'Orion', faction: 'azure', start: START_CANDIDATES[0]!, ai: false },
      { id: 'p2', name: 'Crimson', faction: 'crimson', start: START_CANDIDATES[1]!, ai: true },
    ],
  });
  const mine = Object.values(s.planets).find((p) => p.owner === 'p1')!.id;
  const enemy = Object.values(s.planets).find((p) => p.owner === 'p2')!.id;
  // SPY-24: the enemy capital is out of sight; a spy of p1 has been there, so p1 knows it.
  if (!opts?.fog) s.scouted = { p1: { [enemy]: { owner: 'p2', at: s.time } } };
  const env = {
    s: { ...s, spies: { p1: spies.map(a => ({ ...a, location: a.location === 'cap' ? mine : a.location === 'enemy' ? enemy : a.location })) } } as GameState,
    orders: [] as Action[],
    notes: [] as string[],
    accept: true,
  };
  win.initSpyWindow({
    state: () => env.s,
    me: () => 'p1',
    placeName: (id) => `«${id}»`,
    note: (text) => void env.notes.push(text),
    playerOrder: (a) => (env.orders.push(a), env.accept),
    myIntel: () => [...(env.s.intel?.p1 ?? [])],
    focusWorld: () => {},
  });
  return { win, env, mine, enemy };
}
const order = (a: Action) => ({ type: a.type, payload: a.payload });

describe('тексты окна заведены', () => {
  it('у каждого задания имя и описание, у каждого позывного и занятия — текст', () => {
    for (const task of SPY_TASKS) {
      expect(hasKey(`spy.task.${task}.name`)).toBe(true);
      expect(hasKey(`spy.task.${task}.desc`)).toBe(true);
    }
    for (let i = 0; i < SPY_CALLSIGNS; i++) expect(hasKey(`spy.callsign.${i}`)).toBe(true);
    for (const st of ['rest', 'wait', 'travel', 'work', 'return', 'recruit', 'hidden'])
      expect(hasKey(`spy.status.${st}`)).toBe(true);
    for (const b of ['here', 'unscouted', 'no-owner', 'owner-out', 'own-world', 'coalition'])
      expect(hasKey(`spy.block.${b}`)).toBe(true);
  });

  it('SPM-3: у каждой ветки имя и умения 3-го и 5-го ранга, у ранга — звание, у шага — подпись', () => {
    for (const line of SPY_LINES) {
      expect(hasKey(`spy.line.${line}`)).toBe(true);
      for (const r of SPY_ABILITY_RANKS) expect(hasKey(`spy.ability.${line}.${r}`)).toBe(true);
    }
    for (let r = 1; r <= SPY_MAX_RANK; r++) expect(hasKey(`spy.rank.title.${r}`)).toBe(true);
    for (const e of ['chance', 'detect', 'time', 'price', 'guard']) expect(hasKey(`spy.effect.${e}`)).toBe(true);
    for (const st of ['soon', 'open']) expect(hasKey(`spy.ability.${st}`)).toBe(true);
  });
});

describe('окно «Шпионаж»', () => {
  it('список: фото, имя, место, занятие и одна кнопка по занятию', async () => {
    await boot([
      { id: 1, state: 'rest', location: 'cap' },
      { id: 2, state: 'travel', location: 'w9', op: 'recon', arrivesAt: Date.UTC(2100, 0) },
    ]);
    el('rail-spy').click();
    const html = el('spywin').innerHTML;
    expect(el('spywin').classes.has('show')).toBe(true);
    expect(html).toContain('class="spy-photo"');
    expect(html).toContain(t('spy.callsign.0'));
    expect(html).toContain(t('spy.status.rest'));
    expect(html).toContain(t('spy.status.travel', { task: t('spy.task.recon.name') }));
    expect(html).toContain('data-spy-assign="1"');
    expect(html).toContain('data-spy-cancel="2"');
  });

  it('список: счётчик свободных в шапке, полоса хода, пустой журнал не рисуется', async () => {
    const { env } = await boot([{ id: 1, state: 'rest', location: 'cap' }]);
    const now = env.s.time;
    env.s = {
      ...env.s,
      spies: {
        p1: [
          { id: 1, state: 'rest', location: 'cap' },
          { id: 2, state: 'travel', location: 'w9', op: 'recon', departedAt: now - 1000, arrivesAt: now + 3000 },
          { id: 3, state: 'recruit', location: 'cap', arrivesAt: now + 3000 },
        ],
      },
    } as unknown as GameState;
    el('rail-spy').click();
    const html = el('spywin').innerHTML;
    expect(html).toContain(t('spy.win.free', { n: 1, m: 3 }));
    expect(html).toContain('class="sp-bar" style="width:25%"');
    expect(html.match(/class="sp-bar"/g)).toHaveLength(1); // вербовка без начала — без полосы
    expect(html).toContain('sp-st-travel');
    expect(html).not.toContain(t('spy.log.title'));
    expect(html).not.toContain(t('spy.windows.title'));
    expect(html).toContain(t('spy.windows.empty'));
  });

  it('без шпионов подсказка «дайте шпиону задание» не спорит со строкой о бюро', async () => {
    await boot([]);
    el('rail-spy').click();
    expect(el('spywin').innerHTML).not.toContain(t('spy.windows.empty'));
  });

  it('телефон: из столицы выбирается внедрение, до прибытия саботаж скрыт', async () => {
    const { win } = await boot([{ id: 1, state: 'rest', location: 'cap' }]);
    el('rail-spy').click();
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    expect(el('spywin').innerHTML).not.toContain('data-spy-sel="sabotage"');
    tap('spywin', { '[data-spy-sel]': { spySel: 'relocate' } });
    expect(el('spywin').innerHTML).toContain('data-spy-go="relocate"');
    tap('spywin', { '[data-spy-go]': { spyGo: 'relocate' } });
    expect(win.spyPicking()).toBe(true);
  });

  it('из меню: задание → выбор мира на карте → «Нет» к выбору → «Да» отдаёт приказ', async () => {
    const { win, env, enemy } = await boot([{ id: 1, state: 'rest', location: 'cap' }]);
    el('rail-spy').click();
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    const cards = el('spywin').innerHTML;
    expect(cards.match(/class="sp-card"/g)).toHaveLength(2);
    expect(cards).not.toContain('disabled'); // мир ещё не выбран
    tap('spywin', { '[data-spy-task]': { spyTask: 'relocate' } });
    expect(el('spywin').classes.has('show')).toBe(false);
    expect(el('spypick').classes.has('show')).toBe(true);
    expect(el('spypick').innerHTML).toContain('data-spy-pick-cancel');
    expect(win.spyPicking()).toBe(true);
    win.spyPickTap(enemy);
    expect(el('spywin').innerHTML).toContain('data-spy-yes');
    expect(el('spywin').innerHTML).toContain(t('side.scan.odds', { s: 60, r: 35 }));
    tap('spywin', { '[data-spy-no]': {} });
    expect(win.spyPicking()).toBe(true);
    expect(env.orders).toEqual([]);
    win.spyPickTap(enemy);
    tap('spywin', { '[data-spy-yes]': {} });
    expect(env.orders.map(order)).toEqual([
      { type: 'espionage.spy', payload: { spyId: 1, planetId: enemy, op: 'relocate' } },
    ]);
    expect(win.spyPicking()).toBe(false);
    expect(el('spypick').classes.has('show')).toBe(false);
  });

  it('ПК: цифра 1–8 нажимает карточку по порядку, номер виден на карточке, в списке цифры молчат', async () => {
    const { win } = await boot([{ id: 1, state: 'wait', location: 'enemy' }]);
    el('rail-spy').click();
    expect(key('Digit5')).toBe(false); // список шпионов: заданий нет
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    const cards = el('spywin').innerHTML;
    SPY_TASKS.forEach((_, i) => expect(cards).toContain(`<kbd class="sp-key">${i + 1}</kbd>`));
    expect(key('Digit5', { ctrlKey: true })).toBe(false);
    expect(win.spyPicking()).toBe(false);
    expect(key('Digit5')).toBe(true);
    expect(win.spyPicking()).toBe(false);
    expect(el('spywin').innerHTML).toContain('data-spy-yes');
  });

  it('SPM-10: у сложного задания цена в кредитах и микроэлектронике, у тихого — только кредиты', async () => {
    const { win, enemy } = await boot([{ id: 1, state: 'wait', location: 'enemy' }]);
    el('rail-spy').click();
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    const card = (task: string) => el('spywin').innerHTML.split(`data-spy-task="${task}"`)[1]!.split('</button>')[0]!;
    expect(card('theft')).toContain(`<span>${SPY_OP_COST.theft}</span>`);
    expect(card('theft')).toContain(`class="sp-me"`);
    expect(card('theft')).toContain(`<span>${SPY_OP_MICRO.theft}</span>`);
    expect(card('recon')).toContain(`<span>${SPY_OP_COST.recon}</span>`);
    expect(card('recon')).not.toContain('sp-me');
    expect(card('relocate')).toContain(`<span>${SPY_OP_COST.relocate}</span>`); // переезд больше не бесплатный
    tap('spywin', { '[data-spy-task]': { spyTask: 'theft' } });
    win.spyPickTap(enemy);
    expect(el('spywin').innerHTML).toContain(
      t('spy.task.cost-micro', { c: SPY_OP_COST.theft, m: SPY_OP_MICRO.theft! }),
    );
  });

  it('ПК: цифра погашенного задания на выбранном мире ничего не делает', async () => {
    const { win, enemy } = await boot([{ id: 1, state: 'rest', location: 'cap' }], { fog: true });
    win.openSpyWindow(enemy);
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    key(`Digit${SPY_TASKS.indexOf('theft') + 1}`); // мир в тумане: кража погашена
    expect(el('spywin').innerHTML).not.toContain('data-spy-yes');
    key('Digit1');
    expect(el('spywin').innerHTML).toContain('data-spy-yes');
  });

  it('SPY-24: мир в тумане, где не бывал свой шпион, — сначала только переезд', async () => {
    const { win, enemy } = await boot([{ id: 1, state: 'rest', location: 'cap' }], { fog: true });
    win.openSpyWindow(enemy);
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    const cards = el('spywin').innerHTML;
    expect(cards).not.toContain('data-spy-task="theft"');
    expect(cards).not.toContain('data-spy-task="counter"');
    expect(cards).not.toContain('data-spy-task="recon"');
    expect(cards).not.toContain('data-spy-task="relocate" disabled');
  });

  it('хозяин мира выбыл — только разведка и переезд: остальное ядро отвергнет (E_NO_PLAYER)', async () => {
    const { win, env, enemy } = await boot([{ id: 1, state: 'wait', location: 'enemy' }]);
    env.s.players.p2!.status = 'defeated';
    win.openSpyWindow(enemy);
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    const cards = el('spywin').innerHTML;
    expect(cards).toContain('data-spy-task="theft" disabled');
    expect(cards).toContain('data-spy-task="counter" disabled');
    expect(cards).toContain(t('spy.block.owner-out'));
    expect(cards).not.toContain('data-spy-task="recon" disabled');

  });

  it('невозможный мир объясняется в ленте, а «Отменить выдачу» закрывает выбор', async () => {
    const { win, env, mine } = await boot([{ id: 1, state: 'rest', location: 'cap' }]);
    el('rail-spy').click();
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    tap('spywin', { '[data-spy-task]': { spyTask: 'relocate' } });
    win.spyPickTap(mine);
    expect(env.notes).toEqual([t('spy.block.here')]);
    expect(el('spywin').innerHTML).not.toContain('data-spy-yes');
    tap('spypick', { '[data-spy-pick-cancel]': {} });
    expect(win.spyPicking()).toBe(false);
    expect(env.orders).toEqual([]);
  });

  it('с карточки мира: невозможные задания серые, после задания сразу вопрос', async () => {
    const { win, env, mine } = await boot([{ id: 1, state: 'rest', location: 'cap' }]);
    win.openSpyWindow(mine);
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    const cards = el('spywin').innerHTML;
    expect(cards).not.toContain('data-spy-task="sabotage"');
    expect(cards).not.toContain('data-spy-task="counter" disabled');
    expect(cards).toContain('data-spy-task="relocate" disabled');
    tap('spywin', { '[data-spy-task]': { spyTask: 'counter' } });
    expect(win.spyPicking()).toBe(false);
    tap('spywin', { '[data-spy-yes]': {} });
    expect(env.orders.map(order)).toEqual([
      { type: 'espionage.spy', payload: { spyId: 1, planetId: mine, op: 'counter' } },
    ]);
  });

  it('выбирает конкретный флот в порту и передаёт его идентификатор с приказом', async () => {
    const { win, env, mine } = await boot([{ id: 1, state: 'rest', location: 'cap' }]);
    env.s.fleets.target = { id: 'target', owner: 'p2', location: mine, movement: null, traits: [], units: [] };
    win.openSpyWindow(mine);
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    tap('spywin', { '[data-spy-task]': { spyTask: 'relocate' } });
    expect(el('spywin').innerHTML).toContain('data-spy-carrier');
    tap('spywin', { '[data-spy-yes]': {} });
    expect(env.orders.map(order)).toEqual([
      { type: 'espionage.spy', payload: { spyId: 1, planetId: mine, op: 'relocate', fleetId: 'target' } },
    ]);
  });

  it('«Отменить задание» спрашивает и только после «Да» отдаёт приказ', async () => {
    const { env } = await boot([
      { id: 3, state: 'work', location: 'w9', op: 'counter', arrivesAt: Number.MAX_SAFE_INTEGER },
    ]);
    el('rail-spy').click();
    tap('spywin', { '[data-spy-cancel]': { spyCancel: '3' } });
    expect(el('spywin').innerHTML).toContain('data-spy-yes');
    tap('spywin', { '[data-spy-no]': {} });
    expect(env.orders).toEqual([]);
    tap('spywin', { '[data-spy-cancel]': { spyCancel: '3' } });
    tap('spywin', { '[data-spy-yes]': {} });
    expect(env.orders.map(order)).toEqual([{ type: 'espionage.cancel', payload: { spyId: 3 } }]);
  });

  it('SPM-3: «i» открывает досье — четыре ветки с рангом, званием и опытом; «‹» ведёт назад', async () => {
    await boot([{ id: 1, state: 'rest', location: 'cap', lines: { theft: 7.5, counter: 1 } } as SpyRecordView]);
    el('rail-spy').click();
    let html = el('spywin').innerHTML;
    expect(html).toContain('data-spy-info="1"');
    expect(html).toContain('<b class="sp-rk"'); // сумма рангов на фото: 3 + 1
    expect(html).toContain('>4</b>');
    tap('spywin', { '[data-spy-info]': { spyInfo: '1' } });
    html = el('spywin').innerHTML;
    expect(html.match(/class="sp-br /g)).toHaveLength(4);
    expect(html).toContain(t('spy.rank.sum', { n: 4 }));
    expect(html).toContain(t('spy.rank.title.3')); // звание шпиона — по старшей ветке
    expect(html).toContain(t('spy.rank.xp', { n: (7.5).toLocaleString(LOCALE), m: 10 }));
    expect(html).toContain(t('spy.effect.price', { n: 45 }));
    expect(html).toContain(t('spy.ability.locked', { n: 5 }));
    expect(html).toContain(t('spy.ability.soon')); // 3-й ранг Кражи набран, умения в игре ещё нет
    expect(html).toContain(t('spy.rank.per-rank')); // у ветки без ранга — что даёт один ранг
    tap('spywin', { '[data-spy-back]': {} });
    expect(el('spywin').innerHTML).toContain('data-spy-assign="1"');
    // из окна заданий «‹» досье возвращает к заданиям
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    tap('spywin', { '[data-spy-info]': { spyInfo: '1' } });
    expect(el('spywin').innerHTML).toContain('class="sp-dossier"');
    tap('spywin', { '[data-spy-back]': {} });
    expect(el('spywin').innerHTML).toContain('class="sp-cards"');
  });

  it('SPM-3: новичок без сумм на фото; «Мастер на все руки» — в золотой рамке', async () => {
    const { env } = await boot([{ id: 1, state: 'rest', location: 'cap' }]);
    el('rail-spy').click();
    expect(el('spywin').innerHTML).not.toContain('sp-rk');
    env.s = {
      ...env.s,
      spies: { p1: [{ id: 1, state: 'rest', location: 'cap', lines: { recon: 6, sabotage: 6, theft: 6, counter: 6 } }] },
    } as unknown as GameState;
    tap('spywin', { '[data-spy-info]': { spyInfo: '1' } });
    const html = el('spywin').innerHTML;
    expect(html).toContain('sp-ph sp-gold');
    expect(html).toContain(t('spy.rank.all-rounder'));
  });

  it('SPM-2: цена, срок и шанс задания — с рангом его ветки у этого шпиона', async () => {
    await boot([{ id: 1, state: 'wait', location: 'enemy', lines: { theft: 15 } } as SpyRecordView]);
    el('rail-spy').click();
    tap('spywin', { '[data-spy-assign]': { spyAssign: '1' } });
    const card = (task: string) => el('spywin').innerHTML.split(`data-spy-task="${task}"`)[1]!.split('</button>')[0]!;
    // 5-й ранг Кражи: +75% к цене каждой части, −20% ко времени; у Разведки ранга нет
    expect(card('theft')).toContain(`<span>${SPY_OP_COST.theft * 1.75}</span>`);
    expect(card('theft')).toContain(`<span>${SPY_OP_MICRO.theft! * 1.75}</span>`);
    expect(card('theft')).toContain(t('fmt.hours', { n: 9.6 }));
    expect(card('research')).toContain(`<span>${SPY_OP_COST.research * 1.75}</span>`);
    expect(card('recon')).toContain(`<span>${SPY_OP_COST.recon}</span>`);
    expect(card('recon')).toContain(t('fmt.hours', { n: 12 }));
    tap('spywin', { '[data-spy-task]': { spyTask: 'theft' } });
    expect(el('spywin').innerHTML).toContain(
      t('spy.task.cost-micro', { c: SPY_OP_COST.theft * 1.75, m: SPY_OP_MICRO.theft! * 1.75 }),
    );
  });

  it('SPM-3: опыт за дело — тихо в журнал, новый ранг — в ленту с тостом', async () => {
    const { win, env } = await boot([{ id: 1, state: 'rest', location: 'cap' }]);
    const notes: string[] = [];
    const xp = { owner: 'p1', spyId: 1, line: 'theft', xp: 3, gained: 1, rank: 2 };
    expect(win.tellSpyGrowth('espionage.xp', xp, (s) => notes.push(s))).toBe(true);
    expect(notes).toEqual([]);
    expect(win.spyArchive()[0]?.text).toBe(
      t('log.spy.xp', { who: t('spy.callsign.0'), g: '1', line: t('spy.line.theft') }),
    );
    win.tellSpyGrowth('espionage.rankUp', { owner: 'p1', spyId: 1, line: 'theft', rank: 2 }, (s) => notes.push(s));
    expect(notes).toEqual([
      t('log.spy.rank-up', { who: t('spy.callsign.0'), line: t('spy.line.theft'), n: 2, title: t('spy.rank.title.2') }),
    ]);
    // чужой шпион — не новость, но и дальше ленте разбирать нечего
    expect(win.tellSpyGrowth('espionage.xp', { ...xp, owner: 'p2' }, (s) => notes.push(s))).toBe(true);
    expect(notes).toHaveLength(1);
    expect(win.tellSpyGrowth('espionage.arrived', xp, (s) => notes.push(s))).toBe(false);
    expect(env.notes).toEqual([]);
  });

  it('путь шпиона звучит в журнале его позывным и миром', async () => {
    const { win } = await boot([{ id: 1, state: 'wait', location: 'w9' }]);
    expect(win.spyJourneyLine('espionage.arrived', { owner: 'p1', spyId: 1, planetId: 'w9' })).toBe(
      t('log.spy.arrived', { who: t('spy.callsign.0'), at: '«w9»', task: '' }),
    );
    expect(
      win.spyJourneyLine('espionage.waiting', {
        owner: 'p1',
        spyId: 1,
        planetId: 'w9',
        kind: 'theft',
      }),
    ).toContain(t('spy.task.theft.name'));
    expect(win.spyJourneyLine('espionage.home', { owner: 'p2', spyId: 1 })).toBeNull();
  });
});

it('separates the ongoing recon post from a temporary intel window', async () => {
  const { win, env, enemy } = await boot([{ id: 1, gen: 0, state: 'work', op: 'recon', location: 'enemy' }]);
  Object.assign(env.s.spies!.p1![0]!, { posted: true, mission: 7 });
  const held = { kind: 'planet' as const, target: enemy, layer: 3, mission: 7, until: Number.MAX_SAFE_INTEGER };
  env.s.intel = { p1: [held] };
  win.openSpyWindow();
  const shown = el('spywin').innerHTML;
  expect(shown).not.toContain(String(held.until));
  expect(shown).toContain(t('spy.layer.3'));
  expect(shown.match(/data-spy-depth="3"/g)).toHaveLength(2);
  expect(shown).toContain('3/4');
  const until = env.s.time + 7200000;
  env.s.intel.p1 = [{ kind: 'planet', target: enemy, until }];
  win.refreshSpyWindow();
  expect(el('spywin').innerHTML).toContain(String(until));
  expect(el('spywin').innerHTML).not.toContain('data-spy-depth');
});
