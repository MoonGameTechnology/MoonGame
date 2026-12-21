/**
 * Жизненный цикл матча (REFM-219): установка партии, запуск схватки, забега, полигонов и
 * сетевой партии, уход из матча одной дверью и выходы ⌂, «Покинуть сессию» и итогового экрана.
 *
 * Установка любой партии сбрасывала два десятка состояний присваиваниями в `main.ts`. Теперь
 * чужие состояния гаснут дверями своих владельцев (выбор, лента, туман, забег, соло, тур), а
 * то, что принадлежит самому `main.ts` — мир, своё место, места ИИ, кеш мира, итог и баннер,
 * темп, пиратское знакомство, соло-драйверы, — модуль получает хуками
 * {@link initMatchLifecycle}: импорт из `main.ts` был бы циклом.
 */
import { lessonForMap } from '../../packages/protocol/src/training';
import { httpBase } from '../../decisions/matchQuery';
import { openMatchCreateDialog, type MatchCreateChoice } from './matchCreateDialog';
import { canCreateOnlineMatch, forgetMatchCreation, matchCreationOptions, isCurrentMatchCreator, matchCreator, refreshMatchCreation } from './matchCreation';
import { provingGroundSeats } from '../../decisions/provingGroundSeats';
import { t } from '../../localization/runtime';
import {
  PROVING_GROUND_PLAYER,
  provingGroundState,
} from '../../packages/client/src/gameData';
import { type GameState, shareRoadNetwork } from '../../packages/shared-core/src/index';
import { chainMode, exitChainMode, forgetChainRoutes } from './chainComposer';
import { detach } from './detach';
import { restoreSpyArchive } from './diploWindow';
import type { EndAction } from './endScreen';
import { note, resetEventFeed } from './eventFeed';
import { resetScoutNews } from './scoutNews';
import { type AiProfile, data, newGame, setMatchMode, type SetupConfig } from './game';
import { forgetAutoAssault } from './groupOrders';
import { activeTour, forgetLesson, stopFirstGoals } from './guideFlow';
import { forgetAway } from './helpCenter';
import { disarm } from './interaction';
import { defaultView } from './mapCamera';
import { type MapId } from './mapCatalog';
import { clearFlak } from './mapEffects';
import { refreshVision, resetFogMemory } from './mapFog';
import { forgetAdditive } from './mapInput';
import { needMapPreparation } from './mapLoading';
import { SEAT_META } from './mapPalette';
import { forgetRadarContacts } from './mapRadar';
import { openSeatPicker } from './matchJoin';
import { applyTimeSpeed, hideSwarmDossier, resetThreatAlerts } from './matchTopBar';
import { leaveNetwork } from './netSession';
import { resetSandboxRuntime, sandboxConfig, setSandboxButton } from './sandbox';
import { clearSeatNicks } from './seatNicks';
import { netSetup, openSetup, setupEl, setupMapId, setupSlots, setupSpeed } from './setupScreen';
import { seatAiProfile } from './setupSeats';
import { enterSolo, leaveSolo } from './soloCheckpoint';

declare const __PLAYER_BUILD__: boolean;

/** Что жизненному циклу нужно от игры. Мир, места, темп и экраны хаба — в `main.ts`. */
export interface MatchLifecycleHost {
  /** Мир на экране. */
  world(): GameState;
  /** Своё место. */
  me(): string;
  /** Поставить мир новой партии: своё место `p1`, места ИИ (и NPC с ИИ), геометрия карты и
   *  имена мест. */
  adopt(state: GameState, ai: Map<string, AiProfile>): void;
  /** Забыть экран прошлой партии, которым владеет `main.ts`: пиратское знакомство,
   *  соло-драйверы, кеш производных мира, вспышки, итог, баннер и награду конца. */
  resetScreen(): void;
  /** Остановить поток локальной симуляции. */
  stopSim(): void;
  /** Мир встаёт: темп 0. */
  halt(): void;
  /** Телефонная раскладка. */
  mobile(): boolean;
  /** Порог очков обычной партии — для строки цели. */
  scoreLimit(): number;
  /** Показать дев-управление темпом (пауза и множители) — дев-забег. */
  devSpeedControl(on: boolean): void;
  /** Звук интерфейса. */
  sound(name: 'start'): void;
  /** Домашний мир для неуязвимого дома песочницы; `null` — нет. */
  setSandboxHome(id: string | null): void;
  /** Показать или скрыть экран входа. */
  showConnect(show: boolean): void;
  /** Показать или скрыть хаб. */
  showHub(show: boolean): void;
  /** Открыть хаб. */
  openHub(): void;
  /** Вкладка хаба. */
  hubTab(tab: string): void;
  /** Сервер и позывной из полей хаба; `null` — не заданы (строка статуса уже сказала). */
  resolveServer(): { base: string; nick: string } | null;
}

let game: MatchLifecycleHost;
const $ = (id: string): HTMLElement => document.getElementById(id) as HTMLElement;

/**
 * Выход из партии — одна дверь (REFM-205). Её зовут ⌂ (а через него ‹, рельс и аппаратный
 * Back), итоговый экран, «Одиночная игра» в хабе и в обзоре партий и
 * кнопка тестов. Куда вести игрока дальше, решает вызывающий. Пока выход был копиями, они
 * разошлись: итоговый экран не гасил первые цели, три копии не закрывали сокет, и ни одна
 * не гасила дозвон (см. `leaveNetwork`).
 *
 * - Мир под меню встаёт. В соло иначе ИИ доигрывал бы партию, и «Победа!» ложилась поверх
 *   хаба (BF-29). Сетевому миру после выхода снимков больше не будет, а локальный ход
 *   сочинял бы его сам.
 * - Гайд гаснет (ONB-2): его #spotlight — синглтон на document.body, и незакрытый тур
 *   рисовал свой последний шаг поверх хаба и следующего матча (z-50, выше всего).
 * - Первые цели гаснут (ONB-7): список первой сессии живёт ровно одну партию.
 */
export function leaveMatch(): void {
  game.stopSim();
  game.halt();
  leaveNetwork();
  clearSeatNicks();
  stopFirstGoals();
  activeTour?.stop();
}

export function leaveFromEnd(which: EndAction, wasNet: boolean): void {
  // Уход — через дверь `leaveMatch` (REFM-205): из сетевого матча без дозвона, гайд и
  // первые цели гаснут (матч мог закончиться посреди гайда, ONB-2).
  leaveMatch();
  if (which === 'again') {
    // Соло — сразу в настройку схватки; сеть — в браузер матчей (пересадить тот же
    // стол клиент не может, это отдельный серверный кирпич). Боевая сборка — только сеть
    // (заказ 2026-11-25): после обучения «ещё» — тоже браузер матчей.
    if (wasNet || __PLAYER_BUILD__) {
      game.openHub();
      game.hubTab('games');
    } else {
      openSetup('hub');
    }
  } else {
    game.openHub(); // «В меню»
  }
}

/** A fresh world starts its own journal, scouting baseline and return digest. */
export function resetMatchReports(): void {
  resetEventFeed();
  resetScoutNews();
  resetThreatAlerts();
  forgetAway();
}

// Install a ready GameState as the live match: reset all interaction state, queues,
// camera and log, then hide the setup overlay. `aiPlayers` are the seats the local
// sim drives. Shared by the normal skirmish and (via a hook) the dev test mode.
export function installMatch(
  state: GameState,
  aiPlayers: Map<string, AiProfile>,
  modeId?: string,
): void {
  leaveNetwork(); // свой мир — уже не сетевая партия: гаснут и дозвон, и признак серверного мира
  leaveSolo();
  forgetLesson(); // startGuidedMatch raises it again after its own install
  game.stopSim(); // поток считал мир прошлого матча
  forgetAutoAssault();
  needMapPreparation();
  // PVR-1.1: режим вооружается ЗДЕСЬ, до первого хода часов — как у сервера, где он
  // фиксируется при рождении комнаты. Опущен = обычная партия без режима, и это же
  // снимает режим предыдущего матча: без сброса PvE-волны утекли бы в следующую соло-игру.
  setMatchMode(modeId);
  // ROADS-7: состояние из сохранения прошло через JSON и потеряло метку разделяемой сети
  // дорог — без неё каждый шаг мира копировал бы всю сеть заново.
  shareRoadNetwork(state.planets);
  game.adopt(state, aiPlayers); // мир, своё место p1, места ИИ, геометрия карты и имена мест
  game.resetScreen(); // экран прошлой партии в `main.ts`: пираты, соло-драйверы, итог, кеш мира
  hideSwarmDossier();
  // ONB-2 (found live): a leftover guide from whatever was on screen before (a
  // tutorial the player exited without finishing/skipping, a stale reconnect) must
  // never survive into this match — #spotlight is a document.body singleton, so an
  // un-stopped tour keeps painting its last step over the NEW match too. Runs before
  // `maybeStartPendingTour()` (below) arms this match's own guide, if any.
  activeTour?.stop();
  // Reset interaction + queues + camera to the framed whole-map view.
  disarm('match', game.mobile()); // выбор, прицелы и окна старого матча указывают на то, чего здесь нет
  forgetAdditive();
  if (chainMode) exitChainMode(); // режим «Приказ» не переживает смену матча
  forgetChainRoutes(); // маршруты принадлежат карте СТАРОГО матча
  resetMatchReports();
  resetFogMemory(); // fog memory belongs to the OLD match — and its vision was written into it
  forgetRadarContacts();
  clearFlak();
  restoreSpyArchive(); // SPY-20: донесения старой партии — не о мирах этой
  // The match goal, written AFTER the wipe so it is the first line a player can read.
  // Kept honest against the kernel: victoryModule ends on score (SCORE_LIMIT), on
  // elimination, or on domination — no "capital capture" victory exists.
  const waves = data.modes[modeId ?? '']?.pve?.waves;
  const exercise = lessonForMap(state.mapId);
  // The exercise already opens with a briefing in the guided overlay.
  if (!exercise) note(waves ? t('hud.goal.pve', { n: waves }) : t('hud.goal', { n: game.scoreLimit() }));
  defaultView(); // phone / flagship console: home; simple desktop: whole-map fit
  setupEl.style.display = 'none';
  // SANDBOX — fenced hook. A fresh match starts with no frozen-queue carryover and the
  // practice tools off; startMatch() re-arms them if the setup checkbox was ticked.
  if (!__PLAYER_BUILD__) {
    resetSandboxRuntime();
    sandboxConfig.enabled = false;
    setSandboxButton(false);
  }
  // FOG-13: зрение ЭТОЙ партии — до засевающего шага мира, который вызывающий делает
  // сразу следом, ещё до первого кадра. `s` и `ME` уже новые, а песочница прошлой
  // партии уже снята: её выключенный туман не должен стать «видно всё» новой
  // (замечание Codex на #1490).
  refreshVision();
  // Start the queued tour after the prepared HUD is actually visible.
  game.sound('start'); // приглушённая фанфара — матч начался (соло и дев-сценарии)
}
export function startMatch(
  setup: SetupConfig,
  persist = true,
  scenario: (st: GameState) => GameState = (st) => st,
): void {
  const st = scenario(newGame(setup));
  // Сложность каждого соперника берётся из его строки на экране настройки (AIDIFF-1).
  // Политика локального хоста хранится рядом с миром в одиночном сохранении.
  const profiles = new Map<string, AiProfile>();
  for (const seat of setup.seats) {
    if (!seat.ai) continue;
    const i = SEAT_META.findIndex((m) => m.id === seat.id);
    // Act X: the main-match bot at its standard level, whatever the skirmish setup holds.
    const own = i >= 0 && !setup.trainingLesson ? seatAiProfile(setupSlots[i]) : null;
    profiles.set(seat.id, own ?? 'weak');
  }
  installMatch(st, profiles, st.modeId);
  applyTimeSpeed(setupSpeed); // launch running at the chosen time-flow multiplier
  // SANDBOX — fenced hook. Arm the practice tools for this match from the setup
  // checkbox; remember the home world for the immortal-home toggle and show the opener.
  if (!__PLAYER_BUILD__) {
    sandboxConfig.enabled = ($('setupsandbox') as HTMLInputElement | null)?.checked ?? false;
    game.setSandboxHome(setup.seats[0]?.start ?? null);
    setSandboxButton(sandboxConfig.enabled);
  }
  enterSolo(persist);
}

/**
 * ПОЛИГОН ОСНОВНОЙ ИГРЫ (M2.15, заказ владельца 2026-09-29): все области и весь каталог,
 * старт песочницей (`provingGroundState`). Обычная партия основной игры — без режима, волн
 * и наград; соперник и Рой ходят местами ИИ, (`provingGroundSeats`). В одиночное
 * сохранение полигон не пишется: «Продолжить» в хабе остаётся за обычной партией.
 */
export function startProvingGround(): void {
  leaveMatch();
  const st = provingGroundState(data);
  installMatch(st, provingGroundSeats(st, PROVING_GROUND_PLAYER));
  applyTimeSpeed(setupSpeed);
  game.showConnect(false);
  game.showHub(false);
  note(t('proving-ground.started'));
}

let creatingMatch = false;
export function createOnlineMatch(mapId: MapId, options: Omit<MatchCreateChoice, 'mapId'> = {}): void {
  if (creatingMatch || !canCreateOnlineMatch()) return;
  const srv = game.resolveServer();
  if (!srv) {
    note(t('acc.server-down'));
    return;
  }
  // Подписи у двух кнопок свои: «Создать сетевую игру» в настройке схватки, «Создать» на
  // странице «Матчи» (UIX-17.1). После запроса каждая возвращает свою.
  const buttons = [
    { button: $('setup-network-create') as HTMLButtonElement, label: t('setup.network.create') },
    { button: $('match-create-go') as HTMLButtonElement, label: t('browser.create.go') },
  ];
  creatingMatch = true;
  for (const { button } of buttons) {
    button.disabled = true;
    button.textContent = t('setup.network.creating');
  }
  detach(
    'create match',
    (async () => {
      try {
        await refreshMatchCreation();
        const creator = matchCreator();
        if (!creator) return;
        for (const { button } of buttons) button.disabled = true;
        const res = await fetch(`${httpBase(creator.base)}/matches`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(creator.token ? { authorization: `Bearer ${creator.token}` } : {}),
          },
          body: JSON.stringify({ mapId, ...options }),
        });
        if (!isCurrentMatchCreator(creator)) return;
        if (!res.ok) {
          if (res.status === 401 || res.status === 403) forgetMatchCreation();
          const refusal = (await res.json().catch(() => null)) as { error?: string } | null;
          throw new Error(refusal?.error ?? 'E_CREATE_MATCH');
        }
        const body = (await res.json()) as { matchId: string };
        if (isCurrentMatchCreator(creator)) await openSeatPicker(body.matchId);
      } catch (err) {
        note(
          t(
            err instanceof Error && err.message === 'E_MATCH_QUOTA'
              ? 'setup.network.quota'
              : err instanceof Error && err.message === 'E_BAD_MATCH_NAME' ? 'browser.create.bad-name' : 'setup.network.failed',
          ),
        );
      } finally {
        creatingMatch = false;
        for (const { button, label } of buttons) {
          button.disabled = !canCreateOnlineMatch();
          button.textContent = label;
        }
      }
    })(),
  );
}

/** Поднять жизненный цикл: хуки игры и кнопки выхода (⌂, «Покинуть сессию») и создания
 *  сетевой партии. Зовётся из `main.ts` один раз, на месте прежних слушателей. */
export function initMatchLifecycle(host: MatchLifecycleHost): void {
  game = host;
  $('tomenu').addEventListener('click', () => {
    leaveMatch();
    game.openHub();
  });
  document.getElementById('rail-exit')?.addEventListener('click', () => {
    $('tomenu').click();
  });
  $('setup-network-create').addEventListener('click', () => {
    if (!netSetup && canCreateOnlineMatch()) openMatchCreateDialog(matchCreationOptions(), createOnlineMatch, setupMapId);
  });
  // «Создать» открывает настройки матча; партию создаёт подтверждение в окне.
  $('match-create-go').addEventListener('click', () => {
    if (canCreateOnlineMatch()) openMatchCreateDialog(matchCreationOptions(), createOnlineMatch);
  });
}
