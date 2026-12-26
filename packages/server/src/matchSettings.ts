import { isStartingStock, type StartingStock } from '@void/shared-core';
import { randomInt } from 'node:crypto';

export const PLAYER_MATCH_LIMIT = 2;

/** Настройки новой партии сверх карты и режима.
 *  Хост, который их не применяет, их и не объявляет, и тогда поле в теле — отказ, а не
 *  молча проигнорированное обещание. */
export interface MatchSettingsPolicy {
  /** Допустимые скорости; отсутствует — выбора скорости нет. */
  readonly speeds?: readonly number[];
  /** Скорость хоста по умолчанию (подсказка клиенту). */
  readonly defaultSpeed?: number;
  readonly startingStock?: boolean;
  /** Хост принимает переключатель действий за золото. */
  readonly goldActions?: boolean;
  readonly randomSpawn?: boolean;
  readonly darkFog?: boolean;
  readonly rosterBots?: boolean;
}

export interface MatchSettings {
  readonly timeScale?: number;
  readonly startingStock?: StartingStock;
  readonly goldActions?: boolean;
  readonly randomSpawn?: boolean;
  readonly darkFog?: boolean;
  readonly rosterBots?: true;
}

export type MatchSettingsResult =
  | { ok: true; settings: MatchSettings }
  | { ok: false; code: 'E_BAD_SPEED' | 'E_BAD_SETTINGS' };

/** Разобрать настройки из тела `POST /matches`. */
export function parseMatchSettings(
  body: Record<string, unknown> | undefined,
  policy: MatchSettingsPolicy,
): MatchSettingsResult {
  const settings: { -readonly [K in keyof MatchSettings]: MatchSettings[K] } = {};
  const speed = body?.timeScale;
  if (speed !== undefined) {
    if (typeof speed !== 'number' || !policy.speeds?.includes(speed)) return { ok: false, code: 'E_BAD_SPEED' };
    settings.timeScale = speed;
  }
  if (body?.startingStock !== undefined) {
    if (!policy.startingStock || !isStartingStock(body.startingStock)) return { ok: false, code: 'E_BAD_SETTINGS' };
    settings.startingStock = body.startingStock;
  }
  const gold = body?.goldActions;
  if (gold !== undefined) {
    if (typeof gold !== 'boolean' || !policy.goldActions) return { ok: false, code: 'E_BAD_SETTINGS' };
    settings.goldActions = gold;
  }
  if (body?.randomSpawn !== undefined) {
    if (!policy.randomSpawn || typeof body.randomSpawn !== 'boolean') return { ok: false, code: 'E_BAD_SETTINGS' };
    settings.randomSpawn = body.randomSpawn;
  }
  if (body?.darkFog !== undefined) {
    if (!policy.darkFog || typeof body.darkFog !== 'boolean') return { ok: false, code: 'E_BAD_SETTINGS' };
    if (body.darkFog) {
      settings.darkFog = true;
      settings.randomSpawn = true;
    }
  }
  if (body?.rosterBots !== undefined) {
    if (typeof body.rosterBots !== 'boolean' || (body.rosterBots && !policy.rosterBots))
      return { ok: false, code: 'E_BAD_SETTINGS' };
    if (body.rosterBots) settings.rosterBots = true;
  }
  return { ok: true, settings };
}

/** Скорости на выбор при создании: игровых часов за реальный час. Клиент получает
 *  список из `/matches/capabilities` и своего не держит. */
export const MATCH_SPEEDS: readonly number[] = [1, 2, 4, 8, 12, 24];

/** Скорости, которые объявляет хост: общий список плюс его собственная по умолчанию. */
export function hostSpeeds(defaultSpeed: number): number[] {
  return [...new Set([...MATCH_SPEEDS, defaultSpeed])].sort((a, b) => a - b);
}

/** Настройки сетевой партии, доступные на обоих хостах. */
export function hostMatchSettings(defaultSpeed: number): MatchSettingsPolicy {
  return { speeds: hostSpeeds(defaultSpeed), defaultSpeed, startingStock: true, goldActions: true, randomSpawn: true, darkFog: true };
}

/** Закрепить выбор «действия за золото» в мире новой партии; не выбран — мир как есть. */
export function withMatchRules<S extends { match: object }>(state: S, goldActions?: boolean, randomSpawn?: boolean, darkFog?: boolean): S {
  if (goldActions === undefined && !randomSpawn && !darkFog) return state;
  return { ...state, match: { ...state.match, ...(goldActions !== undefined ? { goldActions } : {}), ...(darkFog ? { randomSpawn: true, darkFog } : randomSpawn ? { randomSpawn } : {}) } };
}

/** A uniform permutation lets the seat store atomically claim the first remaining free world. */
export function spawnCandidates(ids: string[], random: boolean | undefined, preferred?: string): [string[], string?] {
  if (!random) return preferred ? [ids, preferred] : [ids];
  const order = [...ids];
  for (let i = order.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [order[i], order[j]] = [order[j]!, order[i]!];
  }
  return [order];
}
