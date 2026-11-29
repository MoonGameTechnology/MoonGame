import {
  GALACTIC_LESSONS,
  type GalacticLesson,
} from '../../decisions/galacticLessons';
import {
  GUIDE_ASSAULT,
  GUIDE_TARGET,
  guideBuildingOrdered,
  guideFleet,
} from '../../decisions/firstMatchGuide';
import { hullFraction, type GameData, type GameState } from '../../packages/shared-core/src/index';
import { t } from '../../localization/runtime';
import { readLocal, writeLocal } from './localStore';
import type { Rect, SpotlightStep } from './spotlight';
import { esc } from './format';
import { qualifications, lessonTitle } from './lessonQualifications';

import outpostArt from '../art/ships/station.webp';
import researchArt from '../art/ships/frigate.webp';
import repairArt from '../art/ships/cruiser.webp';
import flightArt from '../art/ships/strike-craft.webp';
import landingArt from '../art/ships/dropship.webp';

const lessonDescription = { outpost: 'gw.desc.outpost', research: 'gw.desc.research', repair: 'gw.desc.repair', air: 'gw.desc.air', landing: 'gw.desc.landing' } as const;
const lessonArt = {
  outpost: outpostArt,
  research: researchArt,
  repair: repairArt,
  air: flightArt,
  landing: landingArt,
};

export function chooseLesson(
  nick: string,
  start: (id?: GalacticLesson) => void,
  finished?: GalacticLesson,
): void {
  const done = qualifications(nick);
  const dialog = document.createElement('dialog');
  dialog.className = 'gw-lessons';
  dialog.setAttribute('aria-labelledby', 'gw-lessons-title');
  dialog.innerHTML = `<header class="gw-head"><div><span class="gw-brand">AVERION / GALACTIC WAR</span>
    <h2 id="gw-lessons-title">${esc(t('gw.lessons'))}</h2></div>
    <button class="btn-x gw-exit" aria-label="${esc(t('gw.close'))}">×</button></header>
    <div class="gw-progress"><span>${esc(finished ? t('gw.earned', { name: t(lessonTitle[finished]) }) : t('gw.choice'))}</span>
    <span aria-label="${esc(t('gw.badges'))}">${esc(t('gw.count', { n: done.length }))} <b>${GALACTIC_LESSONS.map((id) => (done.includes(id) ? '◆' : '◇')).join(' ')}</b></span></div>
    <div class="gw-grid"></div>
    <footer><button data-lesson="full">${esc(t('gw.full'))} →</button>
    <label>${esc(t('gw.volume'))}<input type="range" min="0" max="100"></label></footer>`;
  const grid = dialog.querySelector('.gw-grid')!;
  for (const id of GALACTIC_LESSONS) {
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'gw-tile';
    tile.dataset.lesson = id;
    const earned = done.includes(id);
    tile.innerHTML = `<img alt="" src="${lessonArt[id]}"><span class="gw-text">
      ${id === 'outpost' ? '<small>' + esc(t('gw.startHere')) + '</small>' : ''}
      <strong>${esc(t(lessonTitle[id]))}</strong>
      <span>${esc(t(lessonDescription[id]))}</span></span>
      <i aria-label="${esc(t(earned ? 'gw.earnedMark' : 'gw.enter'))}">${earned ? '✓' : '↗'}</i>`;
    grid.append(tile);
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
  anchor(id: string): Rect | null;
}

export function lessonSteps(
  id: GalacticLesson,
  original: SpotlightStep[],
  h: LessonHost,
): SpotlightStep[] {
  const own = () => Object.values(h.world().fleets).filter((f) => f.owner === h.me);
  const at = (planet: string) => own().some((f) => f.location === planet);
  const target = GUIDE_ASSAULT;
  const step = (name: string, when: () => boolean, mark?: string): SpotlightStep => ({
    id: id + '.' + name.slice(3),
    copy: name,
    target: null,
    advance: { on: 'state', when },
    collapsible: true,
    ...(mark ? { anchor: () => h.anchor(mark), reveal: () => h.show(mark) } : {}),
  });
  const action = (name: string, type: string): SpotlightStep => ({
    id: id + '.' + name.slice(3),
    copy: name,
    target: null,
    collapsible: true,
    advance: { on: 'action', type },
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
  if (id === 'outpost') {
    let productionStart: number | undefined;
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
    const built = () =>
      h.world().planets[GUIDE_TARGET]?.buildings.some((b) => b.type === 'metal_station') === true;
    return [
      ...part(['fleet', 'move', 'course', 'course-confirm']).map((s) =>
        s.id === 'fleet' ? { ...s, copy: 'gw.intro', subtle: false, focus: s.reveal } : s,
      ),
      step('gw.arrive', () => h.world().planets[GUIDE_TARGET]?.owner === h.me, GUIDE_TARGET),
      station,
      step('gw.station-wait', built),
      step('gw.metal', () => {
        const metal = h.world().players[h.me]?.resources.metal ?? 0;
        productionStart ??= metal;
        return metal > productionStart;
      }),
    ];
  }
  if (id === 'research')
    return [
      ...original
        .filter((s) => s.stage === 'research')
        .map((s) => ({ ...s, stage: undefined, gate: false, subtle: true })),
      step('gw.home', () => h.selected() === h.home, h.home),
      ...part(['yard', 'yard-ships', 'ship', 'ship-order', 'catalog-close', 'ship-wait']),
    ];
  if (id === 'repair')
    return [
      {
        ...step('gw.fight', () => !h.world().fleets.lesson_patrol),
        reveal: () => h.show(target),
        focus: () => h.show(target),
      },
      step('gw.dock', () => guideFleet(h.world(), h.me)?.location === h.home, h.home),
      step('gw.mend', () => {
        const f = guideFleet(h.world(), h.me);
        return !!f && f.location === h.home && hullFraction(f, h.data) >= 0.999;
      }),
    ];
  if (id === 'air') return [action('gw.sortie', 'shuttle.strike'), action('gw.launch', 'missile.launch')];
  return [
    {
      ...step('gw.load', () =>
        own().some((f) => (f.landing ?? []).some((u) => u.unit === 'militia' && u.count >= 4)),
      ),
      reveal: () => h.show(h.home),
    },
    step('gw.fly', () => at(target), target),
    {
      ...step('gw.land', () => h.world().planets[target]?.owner === h.me),
      reveal: () => h.show(target),
    },
  ];
}
