import { createWebPlatform, type WebPlatformOptions } from './web';
import type { GamePlatform } from './types';

/**
 * Разметка жизненного цикла — то, чего нет у веб-фолбэка.
 *
 * Объявлена ЗДЕСЬ, а не импортируется из `yandex.ts`, ради той же границы, что держат
 * capability-флаги: игровому коду незачем знать имя площадки даже в типах. Методы
 * опциональны на стороне вызывающего (`host.ready?.()`), поэтому «площадки нет» — это
 * не ветка `if`, а просто отсутствие метода.
 */
export interface PlatformHost {
  /** Игрок может начать играть. Ровно один раз за сессию (требование 1.19). */
  ready(): void;
  gameplayStart(): void;
  gameplayStop(): void;
  onPlatformPause(listener: (paused: boolean) => void): () => void;
  /** Кнопка «назад» площадки (`YAG-6.4`). */
  onHistoryBack(listener: () => void): () => void;
  /** Игрок выходит из игры (`YAG-6.4`). */
  onExit(listener: () => void): () => void;
}

export async function createPlatform(options: WebPlatformOptions): Promise<GamePlatform> {
  return createWebPlatform(options);
}

let current: GamePlatform = createWebPlatform({ simulate: false });

export function setPlatform(platform: GamePlatform): void {
  current = platform;
}

export function getPlatform(): GamePlatform {
  return current;
}

/**
 * Флаги площадки (`YAG-6.3`), прочитанные до импорта игры. Каталог (`gameData.ts`)
 * собирается один раз при импорте и берёт их отсюда. По умолчанию пусто — числа поставки.
 */
let remoteFlags: Record<string, string> = {};

export function setRemoteFlags(flags: Record<string, string>): void {
  remoteFlags = flags;
}

export function getRemoteFlags(): Record<string, string> {
  return remoteFlags;
}
