/**
 * Карточка флота (REFM-224) — прямой тест владельца.
 *
 * Карточка рисует свой флот (корпус и щит, параметры, метки эффектов, плитки состава, трюм,
 * маршрут, удар по миру и сводку армии рядом), чужой флот (без приказов, неопознанный — одной
 * сигнатурой), консоль ПК, паспорта мин и ракеты, карточку группы, карточку эскадры в
 * воздухе и всплывашку надбавок, а мир, место, имена, открытую сводку, окно консоли, видимые
 * мины, часы, имя флота, эскадру вылета, флот листа и досье берёт у игры хуками. Здесь
 * проверено то, что текстом не проверить: какая карточка достаётся какому флоту, что видно
 * своему и чужому, когда горят мины и метки, куда ведут плитки, какой приказ и какие
 * кнопки у эскадры в воздухе и когда всплывашка открыта. Каждый тест — свежая загрузка
 * модуля над своим миром. В конце — стык с `main.ts`.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';

import { setLocale, t, tData } from '../../localization/runtime';
import {
  createInitialState,
  type Fleet,
  type GameState,
  type Planet,
  type Player,
  type ShuttleStrike,
  type UnitStack,
} from '../../packages/shared-core/src/index';
import { statSourceKey } from '../../decisions/statModifiers';
import type { Dossier } from './dossiers';
import { TIGHT_DOT } from './panelKit';
import { liveRender, liveText } from './liveTimers.fixture';
import type { SectorType } from './map';
import { HOUR } from './time';
import { worldName } from './planetName';

// Под Node нет языка браузера: рантайм свалился бы в EN, и подписи разъехались бы с ожиданиями.
beforeAll(() => setLocale('ru'));

const planet = (id: string, owner: string | null, extra: Partial<Planet> = {}): Planet =>
  ({
    id,
    owner,
    kind: 'planet',
    planetType: 'terran',
    position: { x: 0, y: 0 },
    resources: {},
    buildings: [],
    garrison: [],
    traits: [],
    links: [],
    ...extra,
  }) as Planet;

const player = (id: string, extra: Partial<Player> = {}): Player =>
  ({
    id,
    name: id,
    faction: 'azure',
    status: 'active',
    resources: { credits: 5000, metal: 5000 },
    ...extra,
  }) as Player;

const fleet = (
  id: string,
  owner: string,
  location: string | null,
  units: UnitStack[],
  extra: Partial<Fleet> = {},
): Fleet =>
  ({
    id,
    owner,
    location,
    movement: null,
    units,
    traits: [],
    battleId: null,
    ...extra,
  }) as unknown as Fleet;

/** Я — p1: мир A с верфью, столица C; N — мир соперника p2; Z — ничейный между ними. */
function world(): GameState {
  const st = createInitialState({ seed: 'fleetcard', version: { data: '0.1.0', manifest: '1' } });
  return {
    ...st,
    time: 10 * HOUR,
    capital: { p1: 'C' },
    planets: {
      A: planet('A', 'p1', {
        buildings: [{ type: 'shipyard', level: 1, hp: 1000 }],
        garrison: [{ unit: 'militia', count: 3 }],
        links: ['Z'],
      }),
      C: planet('C', 'p1'),
      N: planet('N', 'p2', { garrison: [{ unit: 'militia', count: 4 }], links: ['Z'] }),
      Z: planet('Z', null, { links: ['A', 'N'] }),
    },
    players: { p1: player('p1'), p2: player('p2') },
    fleets: {
      F1: fleet('F1', 'p1', 'A', [{ unit: 'cruiser', count: 2 }]),
      F2: fleet('F2', 'p2', 'A', [{ unit: 'cruiser', count: 1 }]),
    },
  } as unknown as GameState;
}

/** Свежая загрузка карточки над миром и игрой, которая отвечает на её вопросы. */
async function boot(over: Record<string, unknown> = {}) {
  vi.resetModules();
  const env = {
    s: world(),
    names: { p1: 'Орион', p2: 'Багровые' } as Record<string, string>,
    info: null as string | null,
    console: null as string | null,
    ordnance: undefined as GameState['ordnance'],
    types: {} as Record<string, SectorType>,
    pc: false,
    unknown: [] as string[],
    march: [] as string[],
    troops: [] as string[],
    panel: null as string | null,
    relocate: false,
    ...over,
  };

  // Туман, выбор, приказы и забег тянут холст и окно браузера — подменены: карточка берёт у
  // них только эти ответы.
  vi.doMock('./graphicsPrefs', () => ({ pcUi: () => env.pc }));
  vi.doMock('./interaction', () => ({ squadMerge: null, troopsPlan: null }));
  vi.doMock('./mapAim', () => ({ squadronRelocateSpots: () => (env.relocate ? [{}] : []) }));
  vi.doMock('./mapFog', () => ({
    fleetKnown: (f: Fleet) => !env.unknown.includes(f.id),
    missileEndpointSeen: (f: Fleet) => !f.flight?.endpointHidden,
    fleetNode: (f: Fleet) => f.location,
    memory: { get: () => undefined },
    myIntel: () => [],
  }));
  vi.doMock('./stewardScreen', () => ({ stewardTechDone: () => false }));
  vi.doMock('./chainComposer', () => ({ marchFlagged: (id: string) => env.march.includes(id) }));
  vi.doMock('./groupOrders', () => ({
    troopsInputFor: (id: string) => (env.troops.includes(id) ? {} : null),
  }));
  vi.doMock('./heroStaff', () => ({ heroDisplayName: (h: { id: string }) => `герой ${h.id}` }));
  // Палитра держит свою связь с игрой и стойки; карточке нужен только цвет стороны.
  vi.doMock('./mapPalette', () => ({
    ownerColor: (owner: string | null) => (owner ? `#side-${owner}` : '#neutral'),
    youColor: '#you',
  }));

  // Свежая загрузка берёт и свежий рантайм локали: без языка браузера он встал бы на EN.
  (await import('../../localization/runtime')).setLocale('ru');
  (await import('./worldQueries')).initWorldQueries({
    world: () => env.s,
    me: () => 'p1',
    note: () => {},
    placeName: (id) => id,
    playerOrder: () => true,
    buildingLocked: () => null as never,
  });
  const m = await import('./fleetCard');
  // Секцию ангара карточка берёт у карточки мира (REFM-223).
  (await import('./worldCard')).initWorldCard({
    world: () => env.s,
    me: () => 'p1',
    names: () => env.names,
    buildUnits: () => [],
    devUi: () => false,
    sectorOf: () => undefined,
    sectorType: (id) => env.types[id],
    radar: () => ({ reach: 0, identify: 0 }),
  });
  m.initFleetCard({
    world: () => env.s,
    me: () => 'p1',
    names: () => env.names,
    fleetInfoFor: () => env.info,
    consoleFleet: () => (env.console ? (env.s.fleets[env.console] ?? null) : null),
    mineView: () => env.ordnance,
    fleetTitleOf: (id) => `Флот «${id}»`,
    sectorType: (id) => env.types[id],
    strikeSquadron: (st) => ({
      id: st.squadronId,
      units: st.units,
      ...(st.cargo ? { cargo: st.cargo } : {}),
    }),
    strikeFrom: (st) =>
      st.base.kind === 'planet' ? { planetId: st.base.id } : { fleetId: st.base.id },
    panelFleet: () => env.panel,
    dossier: (key) => ({ name: `досье ${key}`, body: '' }) as Dossier,
  });
  /** Карточка флота по id. */
  const card = (id: string): string => m.fleetPanelHtml(env.s.fleets[id]!);
  /** Положить флот в мир. */
  const put = (f: Fleet): Fleet => (env.s.fleets[f.id] = f);
  return { m, env, card, put };
}

/** Кнопка действия панели по `data-act`. */
const act = (name: string): string => `data-act="${name}"`;
/** Подзаголовок шапки: всё, что стоит в `<span>` рядом с именем. */
const sub = (html: string): string =>
  /<div class="ptitle">.*?<span>([^<]*)<\/span>/s.exec(html)![1]!;
/** Подпись под именем как разметка: у эскадры в ней живой отсчёт. */
const subLine = (html: string): string =>
  /<div class="ptitle">.*?<span>(.*?)<\/span><\/div>/s.exec(html)![1]!;
/** Что увидит игрок после живого патча к моменту `now`: текст без тегов. */
const seen = (html: string, now: number): string => liveText(html, now);

// Первая загрузка карточки тянет ядро, данные и решения — секунды под нагрузкой полного гейта.
// Граф греется один раз; тесты после `vi.resetModules()` берут его из кеша трансформаций.
beforeAll(async () => {
  vi.stubGlobal('__PLAYER_BUILD__', false);
  await boot();
  vi.unstubAllGlobals();
}, 60_000);
beforeEach(() => {
  vi.stubGlobal('__PLAYER_BUILD__', false);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('какую карточку получает флот', () => {
  it('обычный флот — карточка с именем от игры и сводкой по тапу на имя', async () => {
    const { card } = await boot();
    const html = card('F1');
    expect(html).toContain('Флот «F1»');
    expect(html).toContain('data-act="fleetinfo"');
    expect(html).not.toContain('class="object-brief"');
  });

  it('открытая сводка встаёт рядом с карточкой, а не вместо неё', async () => {
    const { env, card } = await boot({ info: 'F1' });
    const html = card('F1');
    expect(html).toContain('<div class="object-brief">');
    expect(html).toContain('<div class="object-detail"><div class="sec detail-head">');
    expect(html).toContain(act('summaryback'));
    // Сводка другого флота открыта — у этого обычная карточка.
    env.info = 'F2';
    expect(card('F1')).not.toContain('class="object-detail"');
  });

  it('флот, который окно показывает консолью, рисуется консолью', async () => {
    const { env, card } = await boot({ console: 'F1', pc: true });
    expect(card('F1')).toContain('<div class="fconsole">');
    // Консоль только у того флота, на который указала игра.
    env.console = 'F2';
    expect(card('F1')).not.toContain('class="fconsole"');
  });

  it('мина — свой паспорт: заряды, доля за подрыв, без приказов', async () => {
    const { card, put } = await boot();
    put(fleet('M1', 'p2', 'A', [{ unit: 'mine', count: 3 }]));
    const html = card('M1');
    expect(html).toContain(t('mine.card.title'));
    expect(html).toContain(t('mine.card.rule'));
    expect(html).not.toContain('data-act="fleetinfo"');
  });

  it('ракетная мина без модуля не рисуется, хозяину — режим из доклада ядра и снятие', async () => {
    const { env, card, put } = await boot();
    put(fleet('R1', 'p1', 'A', [{ unit: 'rocket_mine', count: 1 }]));
    expect(card('R1')).toBe('');
    put(
      fleet('R1', 'p1', 'A', [{ unit: 'rocket_mine', count: 1, modules: ['rocket_mine_layer'] }]),
    );
    env.ordnance = {
      installations: [],
      controls: { R1: { owner: 'p1', mode: 'confirmed' } },
      warheads: {},
    } as unknown as GameState['ordnance'];
    const html = card('R1');
    expect(html).toContain(t('data.rocket-mine'));
    expect(html).toContain('data-act="rmmode" data-arg="confirmed" aria-pressed="true"');
    expect(html).toContain(act('rmdisarm'));
  });

  it('ракета в полёте — остаток полёта и взрыв, приказов нет', async () => {
    const { env, card, put } = await boot();
    const now = env.s.time;
    put(
      fleet('X1', 'p1', null, [{ unit: 'missile', count: 1, modules: ['rocket_mine_layer'] }], {
        flight: {
          from: { x: 0, y: 0 },
          to: { x: 40, y: 0 },
          departedAt: now,
          arrivesAt: now + HOUR,
        },
      } as Partial<Fleet>),
    );
    const html = card('X1');
    expect(html).toContain(t('missile.card.rule'));
    // Остаток полёта — живой узел (`liveTimers.ts`): цифры ставит патч, а разметка с часами
    // не меняется, иначе лист пересобирался бы каждый кадр.
    expect(seen(html, now)).toContain('1:00:00');
    expect(html).not.toContain('class="chip"');
    env.s.time = now + 0.5 * HOUR;
    expect(card('X1')).toBe(html);
    expect(seen(html, env.s.time)).toContain('0:30:00');
    env.s.fleets.X1!.flight!.endpointHidden = true;
    const hidden = card('X1');
    expect(hidden).toContain(t('missile.card.rule'));
    expect(seen(hidden, env.s.time)).not.toContain('0:30:00');
  });
});

describe('свой флот', () => {
  it('подзаголовок: корабли и десант, на ПК — короткая форма', async () => {
    const { env, card, put } = await boot();
    put(
      fleet('F3', 'p1', 'A', [{ unit: 'cruiser', count: 2 }], {
        landing: [{ unit: 'militia', count: 5 }],
      }),
    );
    expect(sub(card('F3'))).toContain(t('side.fleet.sub', { s: 2, tr: 5 }));
    env.pc = true;
    // Узкая шапка ПК сжимает « · » до тонких пробелов (`panelKit.ts`).
    expect(sub(card('F3'))).toContain(t('side.fleet.sub.pc', { s: 2, tr: 5 }).replace(/ · /g, TIGHT_DOT));
  });

  it('флот без десанта не пишет «0 десанта»', async () => {
    const { env, card, put } = await boot();
    put(fleet('F4', 'p1', 'A', [{ unit: 'cruiser', count: 2 }]));
    expect(sub(card('F4'))).toContain(t('side.fleet.sub.ships', { s: 2 }));
    expect(sub(card('F4'))).not.toContain(t('side.fleet.sub', { s: 2, tr: 0 }));
    env.pc = true;
    expect(sub(card('F4'))).toContain(t('side.fleet.sub.pc.ships', { s: 2 }));
    expect(sub(card('F4'))).not.toContain(
      t('side.fleet.sub.pc', { s: 2, tr: 0 }).replace(/ · /g, '·'),
    );
  });

  it('высадка штурмом: в шапке срок под живой патч, разметка не тикает с часами', async () => {
    // Цифры отсчёта прямо в подписи меняли разметку листа с каждым шагом часов, и лист
    // пересобирался вместе с кнопками удара под курсором (сообщение владельца 2026-10-24).
    const { env, card, put } = await boot({ types: { N: { capturable: true, orbit: true } } });
    const doneAt = env.s.time + 1.5 * HOUR;
    put(
      fleet('F3', 'p1', 'N', [{ unit: 'cruiser', count: 2 }], {
        orbit: 'near',
        landing: [{ unit: 'militia', count: 6 }],
        assaultLanding: { planetId: 'N', startAt: env.s.time, doneAt, troops: { militia: 6 } },
      } as Partial<Fleet>),
    );
    const timer = `<span class="pn-timer" data-at="${doneAt}">…</span>`;
    for (const opts of [
      { pc: false, console: null },
      { pc: true, console: 'F3' },
    ]) {
      Object.assign(env, opts);
      env.s.time = doneAt - 1.5 * HOUR;
      const before = card('F3');
      expect(before).toContain(`⤓ ${t('side.fleet.landing', { t: timer })}`);
      env.s.time = doneAt - 0.25 * HOUR;
      expect(card('F3')).toBe(before);
    }
  });

  it('метка обстрела: срок залпа и подсказка — живые узлы, разметка не тикает с часами', async () => {
    const { env, card, put } = await boot({ types: { N: { capturable: true, orbit: true } } });
    env.s.diplomacy = { 'p1|p2': 'war' } as unknown as GameState['diplomacy'];
    const volleyAt = env.s.time + HOUR;
    put(
      fleet('F3', 'p1', 'N', [{ unit: 'cruiser', count: 3 }], {
        orbit: 'near',
        bombarding: true,
        bombardNextAt: volleyAt,
      } as Partial<Fleet>),
    );
    const html = card('F3');
    const live = liveRender(html, env.s.time);
    expect(live).toContain(`title="${t('side.world.bombard-next', { t: '1:00:00' })}"`);
    expect(seen(html, env.s.time)).toContain(`${t('effect.bombarding')} · 1:00:00`);
    env.s.time = volleyAt - 0.25 * HOUR;
    expect(card('F3')).toBe(html);
    expect(seen(html, env.s.time)).toContain(`${t('effect.bombarding')} · 0:15:00`);
  });

  it('хромой флот помечен в шапке, полоса корпуса краснеет', async () => {
    const { card, put } = await boot();
    put(fleet('F3', 'p1', 'Z', [{ unit: 'cruiser', count: 2, hp: 10 }]));
    const html = card('F3');
    expect(sub(html)).toContain('⚠');
    expect(html).toContain('<span class="hbar low">');
  });

  it('полоса щита — только у флота со щитом', async () => {
    const { card, put } = await boot();
    expect(card('F1')).not.toContain('data-desc="stat:shield"');
    put(fleet('F3', 'p1', 'A', [{ unit: 'swarm_leviathan', count: 1 }]));
    expect(card('F3')).toContain('data-desc="stat:shield"');
  });

  it('форс-марш: ход своего уже с надбавкой, чужого — с меткой ×1.5', async () => {
    const { env, card } = await boot();
    env.march = ['F1', 'F2'];
    expect(card('F1')).not.toContain('⚡×');
    expect(card('F2')).toContain('⚡×1.5');
  });

  it('плитки состава: корабль ведёт в карточку стека, десант — в справочник', async () => {
    const { card, put } = await boot();
    put(
      fleet(
        'F3',
        'p1',
        'Z',
        [
          { unit: 'scout', count: 1 },
          { unit: 'cruiser', count: 2 },
        ],
        {
          landing: [{ unit: 'militia', count: 3 }],
        },
      ),
    );
    const html = card('F3');
    expect(html).toContain('data-shipcard="F3|1"');
    expect(html).toContain('data-codex="u:militia"');
    expect(html).toContain(`<div class="sec">${t('side.fleet.troops')}</div>`);
  });

  it('ветеран — шевроны на плитке, модули — значками', async () => {
    const { card, put } = await boot();
    put(
      fleet('F3', 'p1', 'Z', [{ unit: 'frigate', count: 1, battles: 12, modules: ['mine_layer'] }]),
    );
    const html = card('F3');
    expect(html).toContain('class="ptile ship vet"');
    expect(html).toContain('<span class="pt-mods">');
  });

  it('плитки кораблей — ровной сеткой: модуль значком, свободный отсек точкой', async () => {
    const { card, put } = await boot();
    put(
      fleet('F3', 'p1', 'Z', [
        { unit: 'frigate', count: 12 },
        { unit: 'frigate', count: 1, modules: ['ablative_plating', 'repair_bay'] },
      ]),
    );
    const html = card('F3');
    expect(html).toContain('<div class="ptiles ships">');
    // Счётчик стоит первым — слева в одной строке с силуэтом.
    expect(html).toMatch(
      /class="ptile ship" data-shipcard="F3\|0"[^>]*><span class="pt-top"><span class="pt-c">×12<\/span><span class="pt-ic">/,
    );
    const tiles = html.split('data-shipcard="F3|').slice(1);
    // Голый фрегат — четыре точки, оснащённый — два значка и две точки.
    expect(tiles[0]!.match(/class="pt-free"/g)).toHaveLength(4);
    expect(tiles[0]).not.toContain('class="pt-mod"');
    expect(tiles[1]!.match(/class="pt-mod"/g)).toHaveLength(2);
    expect(tiles[1]!.match(/class="pt-free"/g)).toHaveLength(2);
  });

  it('модулей больше, чем мест в строке, — «+N» с именами спрятанных в подсказке', async () => {
    const { env, card, put } = await boot();
    // Прибавка слотов корпуса у владельца (Sector Zero) — те же отсеки, что видит карточка.
    env.s.players.p1!.arsenal = { slots: { frigate: { utility: 2 } } } as never;
    const six = [
      'ablative_plating',
      'repair_bay',
      'long_range_optics',
      'ion_engine',
      'cargo_bay',
      'radar_module',
    ];
    put(fleet('F3', 'p1', 'Z', [{ unit: 'frigate', count: 1, modules: six }]));
    const html = card('F3');
    expect(html.match(/class="pt-mod"/g)).toHaveLength(3);
    expect(html).toContain(`title="${tData('Ion Engine')}, `);
    expect(html).toContain('>+3</span>');
  });

  it.each([false, true])('повреждённый флот показывает корпус без платного ремонта у верфи и вне дока (ПК %s)', async pc => {
    const { card, put } = await boot({ pc, console: pc ? 'F3' : null });
    for (const location of ['A', 'Z']) {
      put(fleet('F3', 'p1', location, [{ unit: 'cruiser', count: 2, hp: 10 }]));
      const html = card('F3');
      expect(html).toContain(pc ? 'fc-vital hull low' : 'hbar low');
      expect(html).toContain('data-stat="hull"');
      expect(html).not.toContain(act('dockrepair'));
      expect(html).not.toContain(act('instantrepair'));
    }
  });


  it('shows the active radar only to the owner and labels a snapshot during reload', async () => {
    const { env, card, put } = await boot();
    const picket = fleet('P', 'p1', 'A', [{ unit: 'picket_frigate', count: 1, modules: ['radar_module'] }]);
    put(picket);
    expect(card('P')).toContain(act('radarpulse'));
    picket.radarPulseReadyAt = env.s.time + HOUR;
    picket.radarPulse = { at: env.s.time, contacts: [{ kind: 'missile', x: 5, y: 7 }] };
    expect(card('P')).toContain(`${act('radarpulse')} data-arg="P" disabled`);
    expect(card('P')).toContain(t('module-cycle.rocket') + ' (5, 7)');
    picket.owner = 'p2';
    expect(card('P')).not.toContain(act('radarpulse'));
  });

  it('заградитель ставит мины, пока поле не ставится; на перезарядке — отсчёт', async () => {
    const { env, card, put } = await boot();
    put(fleet('F3', 'p1', 'Z', [{ unit: 'frigate', count: 1, modules: ['mine_layer'] }]));
    expect(card('F3')).toContain(`${act('laymines')} data-arg="F3" title=`);
    env.s.minefields = { readyAt: { F3: env.s.time + HOUR } } as unknown as GameState['minefields'];
    const html = card('F3');
    expect(html).toContain(`${act('laymines')} data-arg="F3" disabled`);
    expect(seen(html, env.s.time)).toContain(t('side.fleet.mines.cooldown', { in: '1:00:00' }));
    // Кнопка не пересобирается с отсчётом: под курсором она не мигает.
    env.s.time += 0.5 * HOUR;
    expect(card('F3')).toBe(html);
    expect(seen(html, env.s.time)).toContain(t('side.fleet.mines.cooldown', { in: '0:30:00' }));
    // Без заградителя строки нет.
    expect(card('F1')).not.toContain(act('laymines'));
  });

  it('метки эффектов: бой, голод при десанте и долге; спокойный флот — без полосы', async () => {
    const { env, card, put } = await boot();
    expect(card('F1')).not.toContain('class="row effects"');
    put(
      fleet('F3', 'p1', 'A', [{ unit: 'cruiser', count: 1 }], { battleId: 'B1' } as Partial<Fleet>),
    );
    const battle = card('F3');
    expect(battle).toContain(t('effect.in-battle'));
    expect(battle).toContain(`${act('openbattle')} data-arg="B1"`);
    env.s.players.p1 = { ...env.s.players.p1!, arrears: ['food'] };
    put(
      fleet('F4', 'p1', 'Z', [{ unit: 'cruiser', count: 1 }], {
        landing: [{ unit: 'militia', count: 2 }],
      }),
    );
    expect(card('F4')).toContain(t('effect.hunger'));
    // Голодать некому — метки нет.
    expect(card('F1')).not.toContain(t('effect.hunger'));
  });

  it('герой на борту назван и его аура отмечена', async () => {
    const { env, card, put } = await boot();
    env.s.heroes = { H1: { id: 'H1', owner: 'p1' } } as unknown as GameState['heroes'];
    put(fleet('F3', 'p1', 'Z', [{ unit: 'hero', count: 1 }]));
    const html = card('F3');
    expect(html).toContain('♔ герой H1');
    expect(html).toContain(t('side.fleet.hero-aura'));
  });

  it('из нескольких героев назван тот, кто ведёт этот флот', async () => {
    const { env, card, put } = await boot();
    env.s.heroes = {
      H1: { id: 'H1', owner: 'p1', fleetId: 'F9' },
      H2: { id: 'H2', owner: 'p1', fleetId: 'F3' },
    } as unknown as GameState['heroes'];
    put(fleet('F3', 'p1', 'Z', [{ unit: 'hero', count: 1 }]));
    const html = card('F3');
    expect(html).toContain('♔ герой H2');
    expect(html).not.toContain('герой H1');
  });

  it('в пути — цель и срок прибытия заглушкой под живой патч', async () => {
    const { env, card, put } = await boot();
    const now = env.s.time;
    put(
      fleet('F3', 'p1', null, [{ unit: 'cruiser', count: 1 }], {
        movement: { from: 'A', to: 'Z', departedAt: now, arrivesAt: now + HOUR },
      } as Partial<Fleet>),
    );
    const html = card('F3');
    expect(html).toContain(`data-arrive="${now + HOUR}"`);
    expect(html).toContain('class="pn-eta"');
  });

  it('срок до точки на следующем участке учитывает долю дороги и форс-марш', async () => {
    const { card, env, put } = await boot();
    const { ctx, FORCED_MARCH_MULT } = await import('./game');
    const { fleetTravelSpeed } = await import('../../packages/shared-core/src/index');
    env.s.planets.N!.position = { x: 100, y: 0 };
    const firstLegEnd = env.s.time + HOUR;
    const f = put(fleet('F3', 'p1', null, [{ unit: 'cruiser', count: 1 }], {
      movement: { from: 'A', to: 'Z', path: ['N'], parkT: 0.25, departedAt: env.s.time, arrivesAt: firstLegEnd },
    }));
    const rest = 25 / fleetTravelSpeed(f, ctx(env.s.time, env.s)) * HOUR;
    const at = () => Number(/data-arrive="([^"]+)"/.exec(card(f.id))?.[1]);
    expect(card(f.id)).toContain('data-estimated');
    expect(at()).toBeCloseTo(firstLegEnd + rest);
    env.march.push(f.id);
    expect(at()).toBeCloseTo(firstLegEnd + rest / FORCED_MARCH_MULT);
  });

  it('на тропе — отрезок и доля пути', async () => {
    const { card, put } = await boot();
    put(
      fleet('F3', 'p1', null, [{ unit: 'cruiser', count: 1 }], {
        edge: { from: 'A', to: 'Z', t: 0.25 },
      }),
    );
    expect(card('F3')).toContain('25');
  });

  it('у своего мира — сводка десанта без кнопок, прогноза штурма нет', async () => {
    const { card, put } = await boot();
    put(
      fleet('F3', 'p1', 'A', [{ unit: 'cruiser', count: 1 }], {
        landing: [{ unit: 'militia', count: 2 }],
      }),
    );
    const html = card('F3');
    expect(html).toContain(t('side.ground.title'));
    expect(html).toContain('3 ▸ 2');
    expect(html).not.toContain(t('side.strike.forecast.hint'));
  });

  // UIX-10.6: заголовок «Гарнизон ▸ трюм» сам читает числа строк, поэтому строки легенды под
  // ним и подсказки о ⇅ «Десант» нет, а пустая сводка говорит «нет».
  it('сводка десанта: заголовок и есть легенда, подсказки нет, пустая — «нет»', async () => {
    const { env, card, put } = await boot();
    const ground = (html: string): string => html.slice(html.indexOf(t('side.ground.title')));
    put(
      fleet('F3', 'p1', 'A', [{ unit: 'cruiser', count: 1 }], {
        landing: [{ unit: 'militia', count: 2 }],
      }),
    );
    const full = ground(card('F3'));
    expect(
      full.startsWith(`${t('side.ground.title')}</div><div class="row"><span class="bicon">`),
    ).toBe(true);
    expect(full).not.toContain('class="hint"');
    env.s.planets.A!.garrison = [];
    put(fleet('F4', 'p1', 'A', [{ unit: 'cruiser', count: 1 }]));
    expect(
      ground(card('F4')).startsWith(
        `${t('side.ground.title')}</div><div class="row dim">${t('side.none')}</div></div>`,
      ),
    ).toBe(true);
  });

  it('у нейтрального мира прогноз требует и десант, и гарнизон', async () => {
    const { card, put, env } = await boot({ types: { N: { capturable: true, orbit: true } } });
    const world = env.s.planets.N!;
    world.owner = null;
    const hint = t('side.strike.forecast.hint');
    const ships = [{ unit: 'cruiser', count: 3 }];
    put(fleet('F3', 'p1', 'N', ships, { orbit: 'near' }));
    expect(card('F3')).not.toContain(hint);
    put(fleet('F4', 'p1', 'N', ships, { orbit: 'near', landing: [{ unit: 'militia', count: 20 }] }));
    expect(card('F4')).toContain(t('side.strike.forecast.attacker'));
    expect(card('F4')).toContain(hint);
    world.garrison = [];
    expect(card('F4')).not.toContain(hint);
  });

  // Заказ владельца 2026-11-01: бомбардировка и штурм — в ряду приказов (правило 3г
  // `cmdPresence`), а не отдельным разделом листа. Лист оставляет себе только прогноз.
  it('у чужого мира — прогноз штурма, но кнопок удара в листе нет', async () => {
    const { card, put } = await boot({ types: { N: { capturable: true, orbit: true } } });
    put(
      fleet('F3', 'p1', 'N', [{ unit: 'cruiser', count: 3 }], {
        orbit: 'near',
        landing: [{ unit: 'militia', count: 6 }],
      } as Partial<Fleet>),
    );
    const html = card('F3');
    expect(html).toContain(t('side.strike.forecast.hint'));
    expect(html).not.toContain(act('bombard'));
    expect(html).not.toContain(act('assault'));
    expect(html).not.toContain(t('side.ground.title'));
  });

  it('носитель с трюмом показывает ангар: имя эскадры выделяет её, приказов здесь нет', async () => {
    const { card, put } = await boot();
    put(
      fleet('F3', 'p1', 'Z', [{ unit: 'shuttle_carrier', count: 1 }], {
        hangar: [{ id: 'sq:1', units: [{ unit: 'interceptor', count: 2 }] }],
      } as Partial<Fleet>),
    );
    expect(card('F3')).toContain(`${act('sqpick')} data-arg="sq:1"`);
    expect(card('F3')).not.toContain(act('wingstrike'));
    expect(card('F3')).not.toContain(act('wingunload'));
  });
});

describe('чужой флот', () => {
  it('подпись чужого владельца экранирует недоверенное имя (CWE-79)', async () => {
    const { env, card } = await boot();
    const payload = '<img src=x onerror="alert(1)">';
    env.names.p2 = payload;
    const html = card('F2');
    expect(html).not.toContain(payload);
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  });

  it('опознанный — состав и подпись владельца, приказов и трюма нет', async () => {
    const { card } = await boot();
    const html = card('F2');
    expect(html).toContain('data-shipcard="F2|0"');
    expect(html).toContain(t('side.fleet.foreign.hint', { who: 'Багровые' }));
    expect(html).not.toContain(t('side.ground.title'));
  });

  it('неопознанный — одна сигнатура вместо состава', async () => {
    const { card } = await boot({ unknown: ['F2'] });
    const html = card('F2');
    expect(html).toContain(t('side.fleet.signature', { n: 1 }));
    expect(html).not.toContain('data-shipcard=');
  });

  it('трюм отмеченного флота доступен в сводке до истечения метки', async () => {
    const { env, card } = await boot({ info: 'F2' });
    const target = env.s.fleets.F2!;
    expect(card('F2')).not.toContain('class="fleet-cargo"');
    target.markedUntil = env.s.time + HOUR;
    const html = card('F2');
    expect(html).toContain('class="fleet-cargo"');
    expect(html).not.toContain(act('wingstrike'));
    env.s.time = target.markedUntil;
    expect(card('F2')).not.toContain('class="fleet-cargo"');
  });

  it('сводка армии и у чужого — рядом с карточкой', async () => {
    const { card } = await boot({ info: 'F2' });
    const html = card('F2');
    expect(html).toContain('<div class="object-detail">');
    expect(html).toContain(t('side.fleet.foreign.hint', { who: 'Багровые' }));
  });
});

describe('консоль ПК', () => {
  it('корпус, щит «нет», состав с именами и низ окна', async () => {
    const { card } = await boot({ console: 'F1', pc: true });
    const html = card('F1');
    expect(html).toContain(t('fleet.console.shield.none'));
    expect(html).toContain('<section class="fc-comp">');
    expect(html).toContain('<span class="pt-n">');
    expect(html).toContain('<div class="fc-foot">');
  });

  it('у групп одного корпуса разные карточки, модули, метки повреждений и исходные индексы', async () => {
    const { card, put } = await boot({ console: 'F3', pc: true });
    put(fleet('F3', 'p1', 'Z', [
      { unit: 'frigate', count: 0 },
      { unit: 'frigate', count: 3, modules: ['cargo_bay'], battles: 12 },
      { unit: 'frigate', count: 1, hp: 15 },
      { unit: 'cruiser', count: 1, hp: 4 },
      { unit: 'scout_drone', count: 2 },
    ]));
    const html = card('F3');
    const ships = html.match(/<button class="ptile ship[^>]*>.*?<\/button>/g) ?? [];
    expect(ships).toHaveLength(4);
    expect(ships[0]).toContain('data-shipcard="F3|1"');
    expect(ships[0]).toContain('data-ship-art="frigate"');
    expect(ships[0]).toContain('×3');
    expect(ships[0]).toContain('pt-vet');
    expect(ships[0]!.match(/class="pt-free"/g)).toHaveLength(3);
    expect(ships[1]).toContain('data-shipcard="F3|2"');
    expect(ships[1]).toContain('damaged');
    expect(ships[1]).toContain('15/30');
    expect(ships[2]).toContain('critical');
    expect(ships[2]).toContain('data-ship-art="cruiser"');
    expect(ships[3]).toContain(t('fleet.console.no-slots'));
    expect(ships[3]).not.toContain('pt-free');
  });

  it('портрет зависит от фракции, в бою и в компактном листе сохраняется силуэт', async () => {
    const { env, card, m } = await boot({ console: 'F1', pc: true });
    env.s.players.p1!.faction = 'swarm';
    expect(card('F1')).toContain('data-ship-art="swarmHunter"');
    const ship = { unit: 'cruiser', count: 1 };
    for (const view of ['battle', 'compact'] as const) {
      const tile = m.unitTileHtml(ship, 'p1', '', view);
      expect(tile).toContain('class="pt-ic"');
      expect(tile).not.toContain('data-ship-art=');
    }
  });

  it('маршрут находится за пределами прокручиваемого состава, десант с портретом', async () => {
    const { card, put, env } = await boot({ console: 'F3', pc: true });
    const now = env.s.time;
    put(fleet('F3', 'p1', null, [{ unit: 'frigate', count: 1, modules: ['cargo_bay'] }], {
      landing: [{ unit: 'militia', count: 4 }],
      movement: { from: 'A', to: 'Z', departedAt: now, arrivesAt: now + HOUR },
    }));
    const html = card('F3');
    expect(html).toContain('data-ship-art="militia"');
    expect(html.split('class="fc-foot"')[1]).toContain('class="pn-eta"');
  });

  it('колонка «Десант» — только когда есть что в ней показать', async () => {
    const { env, card, put } = await boot({ pc: true, types: { N: { capturable: true } } });
    env.console = 'F3';
    put(fleet('F3', 'p1', 'Z', [{ unit: 'cruiser', count: 1 }]));
    expect(card('F3')).not.toContain('<section class="fc-land">');
    put(
      fleet('F3', 'p1', 'N', [{ unit: 'cruiser', count: 1 }], {
        landing: [{ unit: 'militia', count: 2 }],
      }),
    );
    const html = card('F3');
    expect(html).toContain('<section class="fc-land">');
    expect(html).toContain(t('side.strike.forecast.hint'));
  });

  it('кнопка погрузки — когда игра предлагает выбор войск', async () => {
    const { card, put } = await boot({ console: 'F3', pc: true, troops: ['F3'] });
    put(
      fleet('F3', 'p1', 'A', [{ unit: 'cruiser', count: 1 }], {
        landing: [{ unit: 'militia', count: 2 }],
      }),
    );
    expect(card('F3')).toContain('class="fc-load"');
  });
});

describe('карточка группы', () => {
  it('итог по бортам и десанту, строка на каждый флот с местом, кнопка сброса', async () => {
    const { env, m } = await boot();
    const now = env.s.time;
    const group = [
      env.s.fleets.F1!,
      fleet('F3', 'p1', null, [{ unit: 'cruiser', count: 1 }], {
        movement: { from: 'A', to: 'Z', departedAt: now, arrivesAt: now + HOUR },
        landing: [{ unit: 'militia', count: 4 }],
      } as Partial<Fleet>),
      fleet('F4', 'p1', null, [{ unit: 'scout', count: 1 }], {
        edge: { from: 'Z', to: 'N', t: 0.5 },
      }),
    ];
    const html = m.taskGroupPanelHtml(group);
    expect(html).toContain(t('side.group.sub', { f: 3, s: 4, tr: 4 }));
    // Флот — его именем, место — именем мира, а не внутренними id.
    const at = (id: string) => worldName(env.s, id);
    expect(html).toContain(`▲ Флот «F1» <span class="dim">${at('A')}</span> · 2</div>`);
    expect(html).toContain(`▲ Флот «F3» <span class="dim">${at('A')}→${at('Z')}</span> · 1+4</div>`);
    expect(html).toContain(`▲ Флот «F4» <span class="dim">⟜ ${at('Z')}–${at('N')}</span> · 1</div>`);
    expect(at('A')).not.toBe('A');
    expect(html).toContain(act('cancel'));
  });
});

describe('плитки и надбавки', () => {
  it('пустой или неизвестный стек плитки не даёт', async () => {
    const { m } = await boot();
    expect(m.unitTileHtml({ unit: 'cruiser', count: 0 }, 'p1', '')).toBe('');
    expect(m.unitTileHtml({ unit: 'nope', count: 1 }, 'p1', '')).toBe('');
  });

  it('в обычной партии выслуга не меняет боевую силу', async () => {
    const { m } = await boot();
    expect(m.veteranPowerOn()).toBe(false);
  });

  it('надбавки — только своему флоту, ответ живёт, пока тот же мир', async () => {
    const { env, m } = await boot();
    expect(m.fleetStatModsOf(env.s.fleets.F2!)).toBeNull();
    const mods = m.fleetStatModsOf(env.s.fleets.F1!);
    expect(mods).not.toBeNull();
    expect(m.fleetStatModsOf(env.s.fleets.F1!)).toBe(mods);
  });

  it('огонь с надбавкой округлён, без надбавок — как есть', async () => {
    const { m } = await boot();
    expect(m.shownFire(10, null)).toBe(10);
    expect(m.shownFire(10, { fire: { factor: 1.26 } } as never)).toBe(13);
  });

  // Удар переехал в «Приказы» (правило 3г `cmdPresence`): ради него пустой трюм колонку
  // больше не держит — в ней не осталось бы ничего, кроме «0 / N».
  it('колонку «Десант» удар по миру больше не держит: пустой трюм — колонки нет', async () => {
    const { env, m, put } = await boot();
    expect(m.fleetLandShown(env.s.fleets.F1!)).toBe(false);
    put(fleet('F3', 'p1', 'N', [{ unit: 'cruiser', count: 1 }]));
    env.types.N = { capturable: true } as SectorType;
    expect(m.fleetLandShown(env.s.fleets.F3!)).toBe(false);
  });
});

/** Свой вылет: три перехватчика с мира A бьют флот F2, долетят через час. */
const strike = (id: string, extra: Partial<ShuttleStrike> = {}): ShuttleStrike =>
  ({
    id,
    owner: 'p1',
    base: { kind: 'planet', id: 'A' },
    squadronId: `sq:${id}`,
    units: [{ unit: 'interceptor', count: 3 }],
    target: { kind: 'fleet', id: 'F2' },
    to: { x: 10, y: 0 },
    departedAt: 10 * HOUR,
    arrivesAt: 11 * HOUR,
    leg: 'out',
    ...extra,
  }) as ShuttleStrike;

describe('эскадра в воздухе', () => {
  /** Кнопка приказа вылета: действие и адрес — id вылета. */
  const order = (name: string, id: string): string => `${act(name)} data-arg="${id}"`;

  it('удар по флоту: позывной, под ним приказ и срок под живой патч, кнопки', async () => {
    const { m, env } = await boot();
    const sp = await import('./squadronPanel');
    const st = strike('S1');
    expect(m.strikeTitle(st)).toBe(
      `${t(sp.SQUADRON_KIND_KEY)} «${sp.squadronCallsignOf('sq:S1')}»`,
    );
    const html = m.aloftPanelHtml(st);
    expect(html).toContain(m.strikeTitle(st));
    expect(html).toContain('background:#side-p1');
    expect(html).toContain('data-codex="u:interceptor"');
    // Приказ и срок — подпись под именем, а не «в полёте» и две строки под шапкой (правка
    // владельца 2026-11-06 по снимку листа).
    expect(subLine(html)).toBe(
      `${t('side.aloft.order.strike', { name: 'Флот «F2»' })} · <span class="pn-timer" data-at="${11 * HOUR}">…</span>`,
    );
    expect(html).not.toContain(t('side.aloft.sub'));
    // Цифры приносит живой патч: с ними в разметке лист пересобирался бы с каждым шагом часов.
    env.s.time += 0.5 * HOUR;
    expect(m.aloftPanelHtml(st)).toBe(html);
    // Кнопки стоят в помеченном ряду: свёрнутый лист телефона показывает из карточки только
    // его (UIX-10.5).
    const row = html.slice(html.indexOf('<div class="row aloft-acts wing-orders'));
    expect(row.length).toBeLessThan(html.length);
    for (const a of ['aloftstrike', 'aloftpatrol', 'aloftsplit', 'wingrecall'])
      expect(row).toContain(order(a, 'S1'));
    // Сесть некуда — перелёт виден помеченным и называет причину (orderGate, заказ владельца
    // 2026-11-26); готовые приказы стоят раньше него. Патруля нет — нечего и держать.
    expect(row).toContain(`${order('aloftrelocate', 'S1')} title="${t('cmd.wing.relocate')} — ${t('order.why.no-base')}" aria-disabled="true" data-why="order.why.no-base"`);
    expect(row.indexOf(act('aloftrelocate'))).toBeGreaterThan(row.indexOf(act('wingrecall')));
    expect(html).not.toContain(act('wingkeep'));
    expect(html).not.toContain(t('side.aloft.returning'));
  });

  it('чужой вылет карточки не даёт', async () => {
    const { m } = await boot();
    expect(m.aloftPanelHtml({ ...strike('S1'), owner: 'p2' })).toBe(
      `<div class="hint">${t('side.empty')}</div>`,
    );
  });

  it('высадка: груз в шапке, приказ «высадить» по имени мира, патруля с грузом нет', async () => {
    const { m, env } = await boot();
    const { worldName } = await import('./planetName');
    const html = m.aloftPanelHtml(
      strike('S2', {
        units: [{ unit: 'landing_shuttle', count: 2 }],
        cargo: [{ unit: 'militia', count: 4 }],
        target: { kind: 'planet', id: 'N' },
      }),
    );
    expect(subLine(html)).toBe(
      `${t('side.aloft.order.land', { name: worldName(env.s, 'N') })} · <span class="pn-timer" data-at="${11 * HOUR}">…</span> · ${t('side.wing.cargo', { n: 4 })}`,
    );
    expect(html).not.toContain(act('aloftpatrol'));
  });

  it('удар по миру — приказ «удар» по имени мира', async () => {
    const { m, env } = await boot();
    const { worldName } = await import('./planetName');
    const html = m.aloftPanelHtml(
      strike('S3', { units: [{ unit: 'bomber', count: 2 }], target: { kind: 'planet', id: 'N' } }),
    );
    expect(html).toContain(t('side.aloft.order.strike', { name: worldName(env.s, 'N') }));
  });

  it('потрёпанная эскадра — корпус в шапке', async () => {
    const { m } = await boot();
    const { aloftCard } = await import('../../decisions/aloftCard');
    const { data } = await import('./game');
    const st = strike('S4', { damage: 10 });
    const hull = aloftCard(st, { me: 'p1', data, relocate: false, split: true })!.hull;
    expect(hull).not.toBeNull();
    expect(subLine(m.aloftPanelHtml(st))).toMatch(
      new RegExp(` · ${t('side.wing.hull', { p: hull! })}$`),
    );
  });

  it('патруль: путь к точке, висение, «держать» и его снятие', async () => {
    const { m } = await boot();
    const patrol = { hours: 3, radius: 40 };
    const out = m.aloftPanelHtml(strike('P1', { target: { kind: 'point' }, patrol }));
    expect(subLine(out)).toMatch(new RegExp(`^${t('side.aloft.order.patrol-out')} · <span class="pn-timer"`));
    // «Держать» — переключатель плиткой, как «Бомбардировка» у флота: горит, пока держится.
    expect(out).toContain(`${order('wingkeep', 'P1')} title="${t('cmd.wing.keep')}" aria-pressed="false"`);
    const held = m.aloftPanelHtml(
      strike('P2', { target: { kind: 'point' }, leg: 'patrol', patrol: { ...patrol, hold: true } }),
    );
    expect(subLine(held)).toMatch(new RegExp(`^${t('side.aloft.order.patrol')} · <span class="pn-timer"`));
    expect(held).toContain(`${order('wingkeep', 'P2')} title="${t('cmd.wing.keep')}" aria-pressed="true"`);
    // Правило целей (SHU-6.18) — тоже переключатель: по умолчанию погашен.
    expect(out).toContain(`${order('wingradar', 'P1')} title="${t('cmd.wing.radar')}" aria-pressed="false"`);
    const radar = m.aloftPanelHtml(strike('P3', { target: { kind: 'point' }, patrol: { ...patrol, radar: true } }));
    expect(radar).toContain(`${order('wingradar', 'P3')} title="${t('cmd.wing.radar')}" aria-pressed="true"`);
  });

  it('повернувшая домой: строка о возврате, бить и отзывать нечего', async () => {
    const { m, env } = await boot();
    const { worldName } = await import('./planetName');
    const html = m.aloftPanelHtml(strike('H1', { leg: 'back' }));
    expect(subLine(html)).toMatch(
      new RegExp(`^${t('side.aloft.order.home', { name: worldName(env.s, 'A') })} · <span class="pn-timer"`),
    );
    expect(html).toContain(`<div class="row dim">${t('side.aloft.returning')}</div>`);
    // Бить, патрулировать и отзывать нельзя, но кнопки видны и называют причину.
    for (const a of ['aloftstrike', 'aloftpatrol', 'wingrecall'])
      expect(html).toMatch(new RegExp(`${order(a, 'H1')} title="[^"]*" aria-disabled="true" data-why="order.why.returning"`));
  });

  it('перелёт на корабль — по имени флота; кнопка — когда игре есть куда сесть', async () => {
    const { m, env } = await boot();
    const st = strike('H2', {
      leg: 'back',
      target: { kind: 'base' },
      base: { kind: 'fleet', id: 'F1' },
    });
    expect(m.aloftPanelHtml(st)).toContain(t('side.aloft.order.relocate', { name: 'Флот «F1»' }));
    expect(m.aloftPanelHtml(st)).toContain(`${order('aloftrelocate', 'H2')} title="${t('cmd.wing.relocate')} — ${t('order.why.no-base')}" aria-disabled="true"`);
    env.relocate = true;
    expect(m.aloftPanelHtml(st)).toContain(`${order('aloftrelocate', 'H2')} title="${t('cmd.wing.relocate')}">`);
  });

  it('одну машину делить нечего; у повернувшей домой одиночки все приказы помечены', async () => {
    const { m } = await boot();
    expect(
      m.aloftPanelHtml(strike('S5', { units: [{ unit: 'interceptor', count: 1 }] })),
    ).not.toContain(act('aloftsplit'));
    const lone = m.aloftPanelHtml(
      strike('H3', { leg: 'back', units: [{ unit: 'interceptor', count: 1 }] }),
    );
    expect(lone).not.toContain(act('aloftsplit'));
    expect(lone).toContain(`<div class="row dim">${t('side.aloft.returning')}</div>`);
    // Готового приказа нет ни одного: каждая плитка ряда (кроме «Ещё») — с причиной.
    const tiles = lone.match(/data-act="(?:aloft|wing)(?!more)[a-z]*"[^>]*>/g) ?? [];
    expect(tiles.length).toBeGreaterThan(0);
    for (const tile of tiles) expect(tile).toContain('aria-disabled="true"');
  });
});

/** Узлы всплывашки и листа без браузера: параметры `stats` стоят в разметке листа, параметр
 *  на высоте `top` экрана высотой `vh`. У всплывашки рамка в 2 px: 80 содержимого, 82 целиком. */
function fakeDom(stats: string[], { top = 715, vh = 800 } = {}) {
  const classes = new Set<string>();
  const pop = {
    innerHTML: '',
    style: {} as Record<string, string>,
    dataset: {} as Record<string, string>,
    classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
    replaceChildren() {
      this.innerHTML = '';
    },
    offsetHeight: 82,
    clientHeight: 80,
    offsetWidth: 200,
    scrollHeight: 80,
  };
  const anchor = { getBoundingClientRect: () => ({ left: 100, top, width: 60, height: 20 }) };
  const side = {
    style: { display: 'flex' },
    querySelector: (sel: string) =>
      stats.some((k) => sel === `[data-stat="${k}"]`) ? anchor : null,
  };
  const listeners: { type: string; fn: (ev: unknown) => void; capture: unknown }[] = [];
  vi.stubGlobal('document', {
    getElementById: (id: string) => (id === 'statpop' ? pop : id === 'side' ? side : null),
    addEventListener: (type: string, fn: (ev: unknown) => void, capture: unknown) =>
      listeners.push({ type, fn, capture }),
  });
  vi.stubGlobal('innerWidth', 1280);
  vi.stubGlobal('innerHeight', vh);
  /** Нажатие на узел, который подходит под селектор `hit`; `null` — мимо всего. */
  const press = (hit: string | null) =>
    listeners[0]!.fn({
      target: {
        closest: (sel: string) =>
          hit !== null && sel.split(',').some((x) => x.trim() === hit) ? {} : null,
      },
    });
  return { pop, side, listeners, shown: () => classes.has('show'), press };
}

describe('всплывашка надбавок', () => {
  it.each([false, true])('shows formation losses before battle on the open card (desktop %s)', async pc => {
    const { m, card, put } = await boot({ console: pc ? 'F3' : undefined, pc });
    const f = fleet('F3', 'p1', 'A', [{ unit: 'cruiser', count: 20 }]);
    put(f);
    expect(card('F3')).toContain(t('fleet.formation.penalty', { pct: '−50%' }));
    const formation = { label: t('fleet.stat.cap.short'), pct: -50 };
    for (const stat of ['atk', 'def', 'spd'] as const) {
      expect(m.statPopModel(f, stat).rows).toContainEqual(formation);
    }
    const speed = m.statPopModel(f, 'spd');
    expect(speed.rows).not.toContainEqual({ label: t('stat.src.limp'), pct: -50 });
    expect(Number(speed.value)).toBe(Number(speed.base) / 2);
  });

  it('атака своего флота — число как в окне, база и строки надбавок от ядра', async () => {
    const { m, env } = await boot();
    const { fleetSummary } = await import('./fleetSummary');
    const { termBody } = await import('./termTip');
    const { data } = await import('./game');
    const f = env.s.fleets.F1!;
    const mods = m.fleetStatModsOf(f)!;
    const raw = fleetSummary(f, data, env.s.time).attack.capped;
    const v = m.statPopModel(f, 'atk');
    expect(v.title).toBe('досье stat:atk');
    expect(v.desc).toBe(termBody('attack'));
    expect(v.value).toBe(String(m.shownFire(raw, mods)));
    expect(v.base).toBe(String(raw));
    expect(v.tone).toBe(mods.fire.tone);
    expect(v.plain).toBeUndefined();
    // Источник надбавки ядро называет само (здесь — сектор), подпись — по его ключу.
    expect(mods.fire.sources.length).toBeGreaterThan(0);
    expect(v.rows).toEqual(
      mods.fire.sources.map((x) => ({ label: t(statSourceKey(x.source)), pct: x.pct })),
    );
    expect(v.total).toBe((mods.fire.factor - 1) * 100);
    const def = m.statPopModel(f, 'def');
    expect(def.desc).toBe(termBody('defense'));
    expect(def.base).toBe(String(fleetSummary(f, data, env.s.time).defense));
  });

  it('чужой флот — одно правило параметра, без строк ядра', async () => {
    const { m, env } = await boot();
    const { fleetSummary } = await import('./fleetSummary');
    const { data } = await import('./game');
    const f = env.s.fleets.F2!;
    expect(m.statPopModel(f, 'atk')).toMatchObject({
      value: String(fleetSummary(f, data, env.s.time).attack.capped),
      tone: 'neutral',
      rows: [],
      total: null,
      plain: true,
    });
  });

  it('ход — с базой и надбавками от ядра', async () => {
    const { m, env } = await boot();
    const f = env.s.fleets.F1!;
    const mods = m.fleetStatModsOf(f)!;
    expect(m.statPopModel(f, 'spd')).toMatchObject({
      value: String(Math.round(mods.speed.value)),
      base: String(Math.round(mods.speed.base)),
      rows: expect.any(Array),
      total: (mods.speed.factor - 1) * 100,
    });
  });

  it('корпус — «сейчас/всего» и входящий урон; щита нет — словами', async () => {
    const { m, env } = await boot();
    const { fleetSummary } = await import('./fleetSummary');
    const { kfmt } = await import('./format');
    const { data } = await import('./game');
    const f = env.s.fleets.F1!;
    const hull = fleetSummary(f, data, env.s.time).hull;
    expect(m.statPopModel(f, 'hull')).toMatchObject({
      value: `${kfmt(hull.cur)}/${kfmt(hull.max)}`,
      sub: t('stat.pop.incoming'),
      lessIsBetter: true,
    });
    expect(m.statPopModel(f, 'shield')).toMatchObject({
      value: t('fleet.console.shield.none'),
      plain: true,
    });
  });

  it('эффективность состава и фактическая численность', async () => {
    const { m, env } = await boot();
    const { COMBAT_UNIT_CAP } = await import('../../packages/shared-core/src/index');
    expect(m.statPopModel(env.s.fleets.F1!, 'cap')).toMatchObject({
      value: `2/${COMBAT_UNIT_CAP} · 100%`,
      plain: true,
    });
  });

  it('тап по параметру открывает всплывашку у него, повторный — закрывает', async () => {
    const { m, env } = await boot({ panel: 'F1' });
    const { statPopHtml } = await import('./fleetConsole');
    const { anchoredPopover } = await import('../../decisions/anchoredPopover');
    const dom = fakeDom(['atk', 'def']);
    m.initStatPop();
    m.toggleStatPop('atk');
    expect(m.statPopOpen()).toBe(true);
    expect(dom.shown()).toBe(true);
    expect(dom.pop.innerHTML).toBe(statPopHtml(m.statPopModel(env.s.fleets.F1!, 'atk')));
    // Высота — по содержимому плюс рамка, а не по наложенному пределу: у низа экрана
    // всплывашка встаёт над параметром ровно на свою высоту.
    const at = anchoredPopover(
      { left: 100, top: 715, width: 60, height: 20 },
      { width: 200, height: 82 },
      { width: 1280, height: 800 },
    );
    expect(at.side).toBe('above');
    expect(dom.pop.style.left).toBe(`${Math.round(at.left)}px`);
    expect(dom.pop.style.top).toBe(`${Math.round(at.top)}px`);
    expect(dom.pop.style.maxHeight).toBe(
      at.maxHeight === null ? '' : `${Math.floor(at.maxHeight)}px`,
    );
    expect(dom.pop.dataset.side).toBe(at.side);
    // Другой параметр — та же всплывашка с его содержимым.
    m.toggleStatPop('def');
    expect(dom.pop.innerHTML).toBe(statPopHtml(m.statPopModel(env.s.fleets.F1!, 'def')));
    m.toggleStatPop('def');
    expect(m.statPopOpen()).toBe(false);
    expect(dom.shown()).toBe(false);
    expect(dom.pop.innerHTML).toBe('');
  });

  it('места нет ни сверху, ни снизу — высота зажата пределом', async () => {
    const { m } = await boot({ panel: 'F1' });
    const { anchoredPopover } = await import('../../decisions/anchoredPopover');
    const dom = fakeDom(['atk'], { top: 40, vh: 100 });
    m.initStatPop();
    m.toggleStatPop('atk');
    const at = anchoredPopover(
      { left: 100, top: 40, width: 60, height: 20 },
      { width: 200, height: 82 },
      { width: 1280, height: 100 },
    );
    expect(at.maxHeight).not.toBeNull();
    expect(dom.pop.style.maxHeight).toBe(`${Math.floor(at.maxHeight!)}px`);
  });

  it('без флота в листе тап ничего не открывает', async () => {
    const { m } = await boot();
    const dom = fakeDom(['atk']);
    m.initStatPop();
    m.toggleStatPop('atk');
    expect(m.statPopOpen()).toBe(false);
    expect(dom.shown()).toBe(false);
  });

  it('ушёл флот из листа, параметр из разметки или спрятан лист — закрывается сама', async () => {
    const { m, env } = await boot({ panel: 'F1' });
    const dom = fakeDom(['atk']);
    m.initStatPop();
    m.toggleStatPop('spd');
    expect(m.statPopOpen()).toBe(false);
    m.toggleStatPop('atk');
    env.panel = 'F2';
    m.renderStatPop();
    expect(m.statPopOpen()).toBe(false);
    expect(dom.shown()).toBe(false);
    env.panel = 'F1';
    m.toggleStatPop('atk');
    dom.side.style.display = 'none';
    m.renderStatPop();
    expect(m.statPopOpen()).toBe(false);
  });

  it('клик мимо закрывает, нажатие на параметр или подсказку термина — нет', async () => {
    const { m } = await boot({ panel: 'F1' });
    const dom = fakeDom(['atk']);
    m.initStatPop();
    expect(dom.listeners).toHaveLength(1);
    expect(dom.listeners[0]).toMatchObject({ type: 'pointerdown', capture: true });
    m.toggleStatPop('atk');
    for (const hit of ['#statpop', '[data-stat]', '.termtip']) {
      dom.press(hit);
      expect(m.statPopOpen()).toBe(true);
    }
    dom.press(null);
    expect(m.statPopOpen()).toBe(false);
    expect(dom.shown()).toBe(false);
    // Открытая заново — с содержимым: память прошлой разметки ушла вместе с ней.
    m.toggleStatPop('atk');
    expect(dom.pop.innerHTML).not.toBe('');
    m.closeStatPop();
    expect(m.statPopOpen()).toBe(false);
  });
});

describe('стык с main.ts', () => {
  const MAIN = readFileSync(new URL('./main.ts', import.meta.url), 'utf8');
  // Лист и выбор его карточки — у хозяина боковой панели (`sidePanel.ts`, REFM-225).
  const PANEL = readFileSync(new URL('./sidePanel.ts', import.meta.url), 'utf8');

  it('main поднимает карточку один раз и отдаёт ей своё состояние', () => {
    expect(MAIN.match(/\ninitFleetCard\(\{/g)).toHaveLength(1);
    for (const hook of [
      'world: () => s,',
      'fleetInfoFor: () => fleetInfoFor,',
      '  consoleFleet,\n',
      '  mineView,\n',
      '  fleetTitleOf,\n',
      'sectorType: sectorTypeOf,',
      '  strikeSquadron,\n',
      '  strikeFrom,\n',
      '  panelFleet,\n',
      'dossier: (key) => objDossier(key),',
    ]) {
      expect(MAIN).toContain(hook);
    }
  });

  it('панель зовёт карточки модуля', () => {
    expect(PANEL).toContain("if (pick.kind === 'group') return taskGroupPanelHtml(pick.fleets);");
    expect(PANEL).toContain("if (pick.kind === 'fleet') return fleetPanelHtml(pick.fleet);");
    expect(PANEL).toContain('if (aloft) return aloftPanelHtml(aloft);');
  });

  it('всплывашку main поднимает до подсказок терминов, держит листом и закрывает «Назад»', () => {
    expect(MAIN.match(/\ninitStatPop\(\);/g)).toHaveLength(1);
    expect(MAIN.indexOf('\ninitStatPop();')).toBeLessThan(MAIN.indexOf('\ninitTermTips();'));
    // `renderPanel` зовёт её на обеих ветках: открытый лист и спрятанный.
    expect(PANEL.match(/\n {4}renderStatPop\(\);\n {4}return;/g)).toHaveLength(1);
    expect(PANEL.match(/\n {2}renderStatPop\(\);\n\}/g)).toHaveLength(1);
    expect(MAIN).toContain("{ id: 'statpop', isOpen: statPopOpen, close: closeStatPop }");
  });

  it('копий карточки в main не осталось', () => {
    for (const gone of [
      'function fleetPanelHtml',
      'function fleetConsoleHtml',
      'function fleetSummaryHtml',
      'function taskGroupPanelHtml',
      'function unitTileHtml',
      'function fleetTilesHtml',
      'function garrisonTilesHtml',
      'function mineCardHtml',
      'function rocketMineCardHtml',
      'function missileCardHtml',
      'function objectPanelHtml',
      'function effectTagText',
      'function fleetStatModsOf',
      'function shownFire',
      'function groundRowsAt',
      'let statModsMemo',
      'function strikeTitle',
      'function strikeBaseName',
      'function aloftOrderText',
      'function aloftPanelHtml',
      'function toggleStatPop',
      'function closeStatPop',
      'function statPopModel',
      'function renderStatPop',
      'let statPop',
      "$('statpop')",
    ]) {
      expect(MAIN).not.toContain(gone);
    }
  });
});
