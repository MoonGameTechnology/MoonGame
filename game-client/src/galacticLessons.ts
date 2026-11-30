import {
  GALACTIC_LESSONS,
  TRAINING_BLOCKS,
  LESSON_FLEET,
  lessonWon,
  type GalacticLesson,
} from '../../decisions/galacticLessons';
import { GUIDE_ASSAULT, GUIDE_TARGET, guideBuildingOrdered } from '../../decisions/firstMatchGuide';
import { type GameData, type GameState } from '../../packages/shared-core/src/index';
import { t } from '../../localization/runtime';
import { readLocal, writeLocal } from './localStore';
import type { Rect, SpotlightStep } from './spotlight';
import { aiming, mobileDraft, selFleet, selSquadron, strikeAim, troopsPlan } from './interaction';
import { hangarBadgeRect } from './mapHangars';
import { esc } from './format';
import { qualifications, lessonTitle } from './lessonQualifications';

import outpostArt from '../art/ships/station.webp';
import researchArt from '../art/ships/frigate.webp';
import repairArt from '../art/ships/cruiser.webp';
import flightArt from '../art/ships/strike-craft.webp';
import landingArt from '../art/ships/dropship.webp';

const blockArt = [outpostArt, researchArt, repairArt, flightArt, landingArt];
const blockKeys = [
  'gw.block.space',
  'gw.block.industry',
  'gw.block.fleet',
  'gw.block.strikes',
  'gw.block.troops',
];
export function chooseLesson(
  nick: string,
  start: (id?: GalacticLesson) => void,
  finished?: GalacticLesson,
  first = false,
): void {
  const done = qualifications(nick);
  const dialog = document.createElement('dialog');
  dialog.className = 'gw-lessons';
  dialog.setAttribute('aria-labelledby', 'gw-lessons-title');
  dialog.innerHTML = `<header class="gw-head"><div>
    <h2 id="gw-lessons-title">${esc(t('gw.lessons'))}</h2></div>
    <button class="btn-x gw-exit" aria-label="${esc(t('gw.close'))}">×</button></header>
    <div class="gw-progress"><span>${esc(finished ? t(first ? 'gw.earned' : 'gw.replayed', { name: t(lessonTitle(finished)) }) : t('gw.choice'))}</span>
    <span aria-label="${esc(t('gw.badges'))}">${esc(t('gw.count', { n: done.length, total: GALACTIC_LESSONS.length }))}</span></div>
    <div class="gw-grid"></div>
    <footer><button data-lesson="full">${esc(t('gw.full'))} →</button>
    <label>${esc(t('gw.volume'))}<input type="range" min="0" max="100"></label></footer>`;
  const grid = dialog.querySelector('.gw-grid')!;
  const selectedBlock = TRAINING_BLOCKS.find((group) =>
    finished ? group.some((id) => id === finished) : group.some((id) => !done.includes(id)),
  );
  for (const [i, block] of TRAINING_BLOCKS.entries()) {
    const section = document.createElement('details');
    section.open = block === (selectedBlock ?? TRAINING_BLOCKS[0]);
    section.innerHTML = `<summary><img alt="" src="${blockArt[i]}"><strong>${esc(t(blockKeys[i]!))}</strong>
      <span>${block.filter((id) => done.includes(id)).length} / ${block.length}</span></summary><div class="gw-pair"></div>`;
    const pair = section.querySelector('.gw-pair')!;
    for (const id of block) {
      const tile = document.createElement('button');
      tile.type = 'button';
      tile.className = 'gw-tile';
      tile.dataset.lesson = id;
      const earned = done.includes(id);
      tile.innerHTML = `<span class="gw-text"><strong>${esc(t(lessonTitle(id)))}</strong>
        <span>${esc(t('gw.brief.' + id))}</span></span>
        <i aria-label="${esc(t(earned ? 'gw.earnedMark' : 'gw.enter'))}">${earned ? '✓' : '→'}</i>`;
      pair.append(tile);
    }
    grid.append(section);
  }
  const volume = dialog.querySelector('input')!;
  volume.value = readLocal('void.lessonAmbience') ?? '45';
  volume.oninput = () => writeLocal('void.lessonAmbience', volume.value);
  dialog.addEventListener('click', (ev) => {
    const button = (ev.target as HTMLElement).closest('button');
    if (!button) return;
    const id = button.dataset.lesson;
    dialog.close();
    if (id === 'full') start();
    else if (GALACTIC_LESSONS.some((lesson) => lesson === id)) start(id as GalacticLesson);
  });
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  document.body.append(dialog);
  dialog.showModal();
}

interface LessonHost {
  world(): GameState;
  me: string;
  home: string;
  data: GameData;
  selected(): string | null;
  show(id: string): void;
  showFleet(location: string): void;
  anchor(id: string): Rect | null;
}

export function lessonSteps(
  id: GalacticLesson,
  original: SpotlightStep[],
  h: LessonHost,
): SpotlightStep[] {
  const ship = () => h.world().fleets[LESSON_FLEET];
  const won = () => lessonWon(id, h.world(), h.me, h.data);
  const target = GUIDE_ASSAULT;
  const step = (name: string, when: () => boolean, mark?: string): SpotlightStep => ({
    id: id + '.' + name.slice(3),
    copy: name,
    target: null,
    advance: { on: 'state', when },
    collapsible: true,
    ...(mark ? { anchor: () => h.anchor(mark), reveal: () => h.show(mark) } : {}),
  });
  const part = (ids: string[]) =>
    original
      .filter((s) => ids.includes(s.id))
      .map((s) => ({
        ...s,
        stage: undefined,
        gate: false,
        subtle: true,
      }));
  const location = () => ship()?.location ?? h.home;
  const selectFleet = (): SpotlightStep => ({
    ...step('gw.select-fleet', () => selFleet === LESSON_FLEET),
    selector: () => `[data-act="selfleet"][data-arg="${LESSON_FLEET}"]`,
    reveal: () => h.showFleet(location()),
    focus: () => h.showFleet(location()),
  });
  const visibleSelector = (...selectors: string[]) =>
    selectors.find((selector) =>
      Array.from(document.querySelectorAll(selector)).some((el) => el.getClientRects().length),
    ) ?? null;
  // The same order bar appears in two different places on phones and desktops.
  const command = (name: string) =>
    visibleSelector(
      `[data-cmd="${name}"]:not(:disabled)`,
      '#mobile-sheet.expanded .mobile-close',
      '[data-cmd="more"]',
      '#mobile-sheet [data-mobile="details"]',
    );
  const flyTo = (name: string, destination: string): SpotlightStep[] => {
    const arrived = () => ship()?.location === destination;
    const flying = () =>
      arrived() || (ship()?.movement?.destination ?? ship()?.movement?.to) === destination;
    const drafted = () =>
      mobileDraft?.order === 'move' &&
      mobileDraft.target.kind === 'planet' &&
      mobileDraft.target.id === destination;
    return [
      {
        ...step(name, () => aiming || drafted() || flying()),
        id: id + '.move',
        selector: () => command('move'),
      },
      { ...step(name, () => drafted() || flying(), destination), id: id + '.destination' },
      { ...step(name, flying), id: id + '.confirm', selector: () => command('mobile-send') },
      { ...step(name, arrived), id: id + '.arrival' },
    ];
  };
  if (id === 'navigation')
    return [
      ...part(['fleet', 'move', 'course', 'course-confirm']).map((s) =>
        s.id === 'fleet' ? { ...s, copy: 'gw.intro', subtle: false, focus: s.reveal } : s,
      ),
      step('gw.arrive', won),
    ];
  if (id === 'mining') {
    const station = step('gw.station', () =>
      guideBuildingOrdered(h.world(), GUIDE_TARGET, h.me, 'metal_station'),
    );
    station.anchor = () => (h.selected() !== GUIDE_TARGET ? h.anchor(GUIDE_TARGET) : null);
    station.subtle = true;
    station.selector = () => {
      if (h.selected() !== GUIDE_TARGET) return null;
      const options = [
        '#constructor.show [data-bw-go="metal_station"]',
        '#constructor.show [data-bwtab="*"]',
        '#constructor.show [data-pw-lane="buildings"]',
        '#constructor.show .pw-lane-back',
        '[data-lift="openbuild"]',
        '[data-act="openbuild"]',
        '#mobile-sheet [data-mobile="details"]',
      ];
      return (
        options.find((selector) =>
          Array.from(document.querySelectorAll(selector)).some(
            (el) => el.getBoundingClientRect().width > 0,
          ),
        ) ?? null
      );
    };
    station.reveal = () => h.show(GUIDE_TARGET);
    station.focus = station.reveal;
    return [station, step('gw.station-wait', won)];
  }
  if (id === 'science')
    return [
      ...part(['tech-menu', 'tech', 'research-tab', 'research-node', 'research']),
      step('gw.wait.science', won),
    ];
  if (id === 'shipyard')
    return [
      step('gw.home', () => h.selected() === h.home, h.home),
      ...part([
        'details',
        'yard',
        'yard-ships',
        'ship',
        'ship-order',
        'catalog-close',
        'ship-wait',
      ]),
    ];
  if (id === 'combat')
    return [selectFleet(), ...flyTo('gw.intercept', target), step('gw.fight', won, target)];
  if (id === 'docking') return [selectFleet(), ...flyTo('gw.dock', h.home), step('gw.mend', won)];
  if (id === 'sortie' || id === 'missile') {
    const base = () => h.world().planets[h.home]!;
    const launched = () =>
      id === 'sortie'
        ? !base().hangar?.some((sq) => sq.units.some((u) => u.unit === 'bomber'))
        : (base().hangar?.find((sq) => sq.id === 'lesson-missile')?.units[0]?.count ?? 0) < 2;
    const instruction = id === 'sortie' ? 'gw.sortie' : 'gw.launch';
    const orderSelector = id === 'sortie' ? '[data-act="wingstrike"]' : '[data-act="msllaunch"]';
    return [
      {
        ...step(instruction, () => !!selSquadron || !!strikeAim || launched() || won()),
        id: id + '.hangar',
        anchor: () => hangarBadgeRect(h.home),
        reveal: () => h.show(h.home),
      },
      {
        ...step(instruction, () => !!strikeAim || launched() || won()),
        id: id + '.arm',
        selector: () =>
          document.querySelector(orderSelector)?.getBoundingClientRect().width
            ? orderSelector
            : '#mobile-sheet [data-mobile="details"]',
      },
      step(instruction, () => launched() || won(), target),
      step(id === 'sortie' ? 'gw.wait.sortie' : 'gw.wait.missile', won),
    ];
  }
  if (id === 'assault')
    return [
      selectFleet(),
      {
        ...step('gw.land', () => !!ship()?.assaultLanding || !!ship()?.battleId || won()),
        selector: () => command('attack'),
      },
      { ...step('gw.land', won), id: 'assault.capture' },
    ];
  const transfer = (load: boolean): SpotlightStep => {
    const name = load ? 'gw.load' : 'gw.unload';
    return {
      ...step(
        name,
        load ? () => (ship()?.landing?.find((u) => u.unit === 'militia')?.count ?? 0) >= 4 : won,
      ),
      selector: () => {
        if (load ? ship()?.loading?.length : ship()?.unloading?.length) return null;
        if (!troopsPlan) return command('troops');
        return visibleSelector(
          '[data-cmd="tok"]:not(:disabled)',
          `[data-cmd="tmax"][data-unit="militia"][data-dir="${load ? 1 : -1}"]:not(:disabled)`,
          `[data-cmd="tdirection"][data-direction="${load ? 'load' : 'unload'}"]`,
        );
      },
    };
  };
  return [selectFleet(), transfer(true), ...flyTo('gw.fly', target), transfer(false)];
}
