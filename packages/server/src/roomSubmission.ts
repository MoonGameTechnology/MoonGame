import type { GameState, DomainEvent, ReplayStep, StateDelta, PlayerArsenal } from '@void/shared-core';
import type { RoomPeer, ActionReceipt } from './matchRoomTypes';

/** The durable verdict of a committed apply (`commitApply`). `durable:false` marks a
 *  TRANSIENT failure (the store was unreachable) that the gated path must NOT cache in the
 *  ActionGate — the action stays retriable, exactly like the room's own transient rejects. */
export type CommitVerdict =
  | { ok: true }
  | { ok: false; code: string; durable: true }
  | { ok: false; code: string; durable: false };
export const TRANSIENT_VERDICT: CommitVerdict = { ok: false, code: 'E_UNAVAILABLE', durable: false };

/**
 * Что случится, если применить это действие СЕЙЧАС (NETA2-8) — вычислено, но ещё не
 * случилось. Оркестрация подачи одна на оба пути коммита, и различаются они ровно тем,
 * что durable вставляет `await persist` между планом и его коммитом; чтобы это осталось
 * единственным различием, вычисление вынесено в чистый `planApply`, а фиксация — в
 * `commitPlan`. Раньше здесь стояли ДВЕ полные реализации, и это была структурная
 * причина дрейфа (NETA2-0a, расхождение `seq`).
 */
export type ApplyPlan =
  /** Мир не удалось догнать: состояние не меняется вовсе, дальше — только отказ. */
  | { kind: 'advance-failed'; code: string }
  /** Ядро отвергло действие, но догон УЖЕ посчитан: коммитится он один (SRV-1). */
  | { kind: 'rejected'; code: string; state: GameState; events: DomainEvent[]; steps: ReplayStep[] }
  /** Действие принято: коммитится итоговое состояние и события догона + применения. */
  | {
      kind: 'applied';
      state: GameState;
      events: DomainEvent[];
      at: number;
      advanced: GameState;
      steps: ReplayStep[];
    };
/** План, у которого есть что коммитить (всё, кроме несостоявшегося догона). */
export type CommittablePlan = Extract<ApplyPlan, { kind: 'rejected' | 'applied' }>;

/** A delta that changes nothing. */
export function isEmptyDelta(delta: StateDelta): boolean {
  return (
    Object.keys(delta.changed).length === 0 &&
    Object.keys(delta.removed).length === 0 &&
    delta.meta === undefined &&
    delta.removedMeta === undefined
  );
}

/** Вердикт фронта подачи — дедупа и лимита (NETA2-8). Стоял тремя копиями: у голого
 *  sync-submit, у голого durable-submit и у серверного submit; расходились они молча
 *  (гейтованный путь имеет свой фронт — там дедуп живёт в `ActionGate`). */
export type FrontDecision =
  /** Такой `actionId` уже применялся: отвечаем кэшем, повторно НЕ применяем. */
  | { kind: 'cached'; receipt: ActionReceipt }
  /** Игрок превысил лимит подач: отказ ТРАНЗИЕНТНЫЙ, квитанции нет — повтор доедет. */
  | { kind: 'rate-limited' }
  /** Проходи. */
  | { kind: 'pass' };

const OPEN = 1;
export function canSend(peer: RoomPeer): boolean {
  return peer.readyState === undefined || peer.readyState === OPEN;
}

/** Best-effort actionId from a raw envelope, for correlating a gate rejection back to the
 *  client's action. The legit client always sends a string actionId
 *  (`createActionEnvelope`), so `''` only arises for a malformed/hostile envelope — its
 *  rejection is then simply not correlated (the client's handler ignores an empty
 *  actionId) and dropped, which is harmless. There is NO clientSeq fallback. */
export function envelopeActionId(envelope: unknown): string {
  if (envelope !== null && typeof envelope === 'object') {
    const id = (envelope as { actionId?: unknown }).actionId;
    if (typeof id === 'string') return id;
  }
  return '';
}

/** LARS-1: is a freshly-read live snapshot the same as what's already on the
 *  player? Both sides come out of `arsenalSnapshotOf` (sorted, deduped), so a
 *  plain per-array compare is exact — used to skip a no-op `arsenal.sync`. */
export function sameArsenal(a: PlayerArsenal, b: PlayerArsenal): boolean {
  const eq = (x: string[], y: string[]): boolean =>
    x.length === y.length && x.every((v, i) => v === y[i]);
  return eq(a.hulls, b.hulls) && eq(a.modules, b.modules) && JSON.stringify(a.stars ?? {}) === JSON.stringify(b.stars ?? {}) && JSON.stringify(a.rarity ?? {}) === JSON.stringify(b.rarity ?? {});
}
