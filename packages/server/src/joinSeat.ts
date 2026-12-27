import { heroCollection, scientistCollection, scientistThresholds } from './commanderCollection';
import { activeHeroCardIds, heroSkillLayout, isHeroCardId, type HeroCardRanks, type Context, type Action, type GameState, type HeroSkillPresets } from '@void/shared-core';

/**
 * Что вход делает с МЕСТОМ и ДОМОМ игрока (ENTRY-1).
 *
 * `POST /matches/:id/join` несёт два независимых пожелания — `slot` (где начинаешь) и
 * `faction` (кем играешь). Их разделение — решение BF-30, и оно намеренное: дом не
 * привязан к стартовой точке, поэтому сводить их в одно поле нельзя.
 *
 * Прототипный хост (`game-client/netserver.ts`) это реализует, канонический сервер — нет:
 * его `join` принимал ТРИ параметра вместо пяти, объявленных `MatchApiDeps`, и два
 * последних отбрасывал. Ни ошибки, ни предупреждения: функция с меньшим числом
 * параметров совместима с более широкой сигнатурой, поэтому TypeScript такое пропускает,
 * а тестов у хостовой обвязки не было. Решение вынесено сюда именно поэтому — чтобы у
 * него был тест, который ловит потерю аргумента, а не только happy path.
 *
 * 1. **Место из AvA-ростера не обсуждается.** Рострованный аккаунт играет ФИКСИРОВАННОЕ
 *    место, и дом ему определён тем же ростером. Пожелание игрока здесь не применяется
 *    вовсе: иначе участник войны переобувался бы в другой дом на входе, и расклад,
 *    под который корпорации собирали состав, менялся бы после блокировки. Заявку на
 *    это место подаёт только первый вход: повтор ядро отбивает (`E_SEAT_CLAIMED`), и
 *    участник битвы, вышедший из неё, не смог бы вернуться (CORP-5).
 * 2. **Дом переписывается только при НОВОМ захвате.** На возврате в свой матч выбор
 *    игнорируется: игрок уже сыграл под этим домом — бонусы дома учтены в его экономике,
 *    флоты построены, войны объявлены. Смена дома на реконнекте переписала бы историю
 *    матча задним числом.
 * 3. **Нет свободного места — отказ, а не «посадим куда-нибудь».** Резолвер уже учёл
 *    пожелание по слоту (и сам откатился на любое свободное, если занято); если он
 *    вернул пусто — сажать некуда.
 * 4. **Принимаем ровно тот дом, который сами и предложили.** Строка приходит от клиента
 *    и уходит прямо в авторитетное состояние матча, а дом — это КЛЮЧ ДАННЫХ:
 *    `data.factions[player.faction]` читают и пассивки (`faction.ts`), и стартовый
 *    набор (`factionStart.ts`), и радиус радара (`visibility.ts`). Неизвестный id
 *    ничего не роняет — он МОЛЧА обнуляет игроку все бонусы дома: лукапы вернут
 *    undefined, и человек будет думать, что играет за выбранный дом, не играя ни за
 *    какой. Поэтому неизвестный дом — отказ (`E_UNKNOWN_FACTION`), а не «посадим с
 *    домом по умолчанию»: тихая подмена хуже честного отказа (инвариант fail-secure).
 *
 *    Сверяем со списком домов ЭТОГО матча, а не с каталогом данных: сервер отдаёт
 *    ровно этот список в `GET /matches/:id/seats`, из него клиент и рисует выбор —
 *    значит проверка совпадает с предложением по построению, и разъехаться им негде.
 *    Каталог данных был бы шире предложенного, и дом, которого в матче нет, прошёл бы
 *    проверку, дав игроку дом без единого места в раскладе.
 *
 *    Сверяем только там, где дом ПРИМЕНЯЕТСЯ (новый захват вне AvA) — иначе стухший
 *    `&faction=` в закладке запирал бы игрока в его же матче на реконнекте, а по
 *    правилам 1–2 он там всё равно игнорируется.
 * 5. **Заявка подаётся и тогда, когда игрок ничего не выбрал.** Иначе место осталось бы
 *    НЕЗАЯВЛЕННЫМ, и тот же игрок прислал бы `seat.claim` позже — то есть сменил бы дом
 *    посреди партии, ровно то, что правило 1 и запрещает. Пустая заявка законна
 *    (`seatClaim.ts`, правило 4) и служит замком: место помечено занятым, переиграть
 *    его больше нельзя. По той же причине заявка идёт и на AvA-месте — пустая, потому
 *    что там решает ростер.
 * 6. **Возврат на НЕЗАЯВЛЕННОЕ место доводит заявку до конца.** Кресло пишется в двух
 *    местах — бронь в хранилище и заявка в состоянии матча, — и между ними вход мог
 *    оборваться: бронь есть, заявки нет. Такое кресло не истекает (`seatExpiry.ts`
 *    пропускает незаявленные), `seat.confirm` его не закрепляет, а выбор дома
 *    потерян. Поэтому «возврат» решает не хранилище, а состояние: нет `claimedAt` —
 *    это всё ещё первый захват. Переписать уже заявленное так нельзя: заявку
 *    редьюсер принимает ровно один раз.
 */

/** Что известно к моменту решения. */
export interface JoinSeatInput {
  /** Фиксированное место из AvA-ростера — если это AvA-матч (правило 1). */
  avaPlayerId?: string | undefined;
  /** Что вернул обычный резолвер мест: место и признак первого захвата. */
  resolved?: { playerId: string; isNew: boolean } | null | undefined;
  /** Заявлено ли это место В СОСТОЯНИИ матча (`player.claimedAt`). `false` на возврате —
   *  бронь есть, заявки нет, и вход её доподаёт (правило 6). Не передано — заявлено;
   *  на AvA-месте решает только `true`: брони там нет, первый вход — тот, где заявки ещё
   *  нет (правило 1). */
  claimed?: boolean | undefined;
  /** Дом, который выбрал игрок (`faction` из запроса). */
  preferredFaction?: string | undefined;
  /** Дома, которые есть В ЭТОМ МАТЧЕ — тот же список, что уходит в `/seats` (правило 4). */
  knownFactions: readonly string[];
}

/** Чем кончается вход: место (и заявка, если её надо подать) либо код отказа. */
export type SeatClaim =
  | {
      ok: true;
      playerId: string;
      /** Подать `seat.claim` этим выбором. `null` — заявка не нужна (возврат в свой матч). */
      claim: { faction?: string } | null;
    }
  | { ok: false; code: 'E_MATCH_FULL' | 'E_UNKNOWN_FACTION' };

/** Какое место достаётся и надо ли подать заявку (правила 1–5). */
export function seatClaim(input: JoinSeatInput): SeatClaim {
  // AvA: место фиксировано ростером, выбор игрока не применяется — но заявку подаём
  // ПУСТОЙ, чтобы место было помечено занятым и его нельзя было переиграть позже.
  // Возврат на уже заявленное место заявку не подаёт.
  if (input.avaPlayerId !== undefined) {
    return { ok: true, playerId: input.avaPlayerId, claim: input.claimed === true ? null : {} };
  }
  const resolved = input.resolved;
  if (!resolved) return { ok: false, code: 'E_MATCH_FULL' };
  if (!resolved.isNew && input.claimed !== false) {
    return { ok: true, playerId: resolved.playerId, claim: null };
  }
  const wanted = input.preferredFaction;
  if (!wanted) return { ok: true, playerId: resolved.playerId, claim: {} };
  if (!input.knownFactions.includes(wanted)) {
    return { ok: false, code: 'E_UNKNOWN_FACTION' };
  }
  return { ok: true, playerId: resolved.playerId, claim: { faction: wanted } };
}

/** Комната, в которую подаётся заявка: ровно то, что нужно подаче (`MatchRoom`). */
export interface ClaimRoom {
  readonly state: GameState;
  readonly matchRewardSnapshot?: { policy: { heroSkillCards?: 1 | 2 } } | undefined;
  liveContext?(): Context;
  canApplyAll(state: GameState, actions: readonly Action[], now: number): string | null;
  submitServerAction(playerId: string, action: Action): Promise<{ ok: boolean; code?: string }>;
}

/** Чем кончается посадка: место — или отказ, после которого кресло снова свободно. */
export type SeatAdmission =
  | { ok: true; playerId: string }
  | {
      ok: false;
      error: 'E_MATCH_FULL' | 'E_UNKNOWN_FACTION' | 'E_CLAIM_REFUSED';
      /** Код ядра, которым отбита заявка (`E_UNKNOWN_SCIENTIST` и т.п.). */
      reason?: string;
    };

// One lazy, verified snapshot for all account-derived fields of this seat claim.
export function accountLoadout(store: import('./metaEconomyStore').MetaEconomyStore, accountId: string, heroes = true) {
  let snapshot: ReturnType<typeof store.read> | undefined;
  const scientistAccount = () => (snapshot ??= store.read(accountId, 'match'));
  const heroStars = async (collection: boolean) => {
    const account = await scientistAccount();
    const progress = collection ? heroCollection(account) : account.heroProgress ?? {};
    return Object.fromEntries(Object.entries(progress).map(([id, hero]) => [id, hero.stars]));
  };
  return heroes ? { scientistAccount, heroStars } : { scientistAccount };
}

/**
 * Посадить игрока так, чтобы ОТКАЗ НЕ ОСТАВЛЯЛ ЗАНЯТОГО КРЕСЛА (плейтест 2026-10-09, PT-09).
 *
 * Резолвер бронирует кресло в хранилище раньше, чем вход узнаёт, примут ли выбор. Раньше
 * отказ на этом шаге возвращал ошибку, а бронь оставалась: кресло числилось за логином
 * навсегда (незаявленное не истекает), а повторный вход считался «возвратом» и выбор
 * игрока молча терял. Хуже того, отказ ЯДРА (неизвестный учёный) вообще не проверялся —
 * игрок получал билет на место, которое редьюсер ему не дал.
 *
 * 1. **Бронь этого входа снимается при любом отказе.** Только своя: кресло, которое
 *    логин держал до входа, отказ у него не отнимает.
 * 2. **Заявку сперва судит ядро на черновике** (`canApplyAll`), и подаётся только
 *    принятая. Отказ на черновике не оставляет квитанции, а она здесь мешала бы:
 *    идентификатор заявки детерминирован, и исправленный повтор получил бы из кэша
 *    прежний отказ.
 * 3. **Отказ подачи — отказ входа.** Билета без принятой заявки не бывает (fail-secure).
 * 4. **Комнаты нет — вход без заявки**, как и было на каноническом сервере: отказывать во
 *    входе из-за непроснувшейся комнаты нельзя, а незаявленное кресло доподаст
 *    следующий вход (правило 6 выше).
 */
export async function admitSeat(args: {
  matchId: string;
  claim: SeatClaim;
  /** Кресло забронировано ЭТИМ входом (резолвер вернул `isNew`). */
  reserved: boolean;
  /** Снять бронь этого входа. */
  release: () => Promise<unknown>;
  room: ClaimRoom | null | undefined;
  scientists?: readonly string[] | undefined;
  scientistAccount?: () => Promise<import('@void/protocol').MetaEconomyAccount>;
  heroPresets?: () => Promise<HeroSkillPresets>;
  heroStars?: (collection: boolean) => Promise<Record<string, number>>;
}): Promise<SeatAdmission> {
  const refuse = async (
    error: 'E_MATCH_FULL' | 'E_UNKNOWN_FACTION' | 'E_CLAIM_REFUSED',
    reason?: string,
  ): Promise<SeatAdmission> => {
    if (args.reserved) await args.release();
    return { ok: false, error, ...(reason !== undefined ? { reason } : {}) };
  };
  const { claim, room } = args;
  if (!claim.ok) return refuse(claim.code);
  if (!claim.claim || !room) return { ok: true, playerId: claim.playerId };
  const collectionSeat = room.state.players[claim.playerId]?.accountCollections;
  const scientists = collectionSeat && args.scientistAccount ? args.scientists?.length ? args.scientists : ['overseer'] : args.scientists;
  const cardPolicy = collectionSeat ? room.matchRewardSnapshot?.policy.heroSkillCards : undefined;
  let skillRanks: HeroCardRanks | undefined;
  let pursuitRank: number | undefined;
  if (collectionSeat && args.scientistAccount && scientists) {
    try {
      const account = await args.scientistAccount();
      pursuitRank = account.pursuitRank;
      if (cardPolicy === 2) skillRanks = account.skillRanks ?? {};
      if (account.skillRanks && cardPolicy === 1) {
        // The v1 capsule rejects newly introduced passive IDs even on an otherwise valid claim.
        skillRanks = {};
        for (const id of activeHeroCardIds) {
          const rank = account.skillRanks[id];
          if (rank !== undefined) skillRanks[id] = rank;
        }
      }
      const shards = scientistCollection(account);
      if (scientists.length > 2 || scientists.some(id => !Object.hasOwn(shards, id) || shards[id]! < scientistThresholds[id]!))
        return refuse('E_CLAIM_REFUSED', 'E_SCIENTIST_LOCKED');
    } catch { return refuse('E_CLAIM_REFUSED', 'E_UNAVAILABLE'); }
  }
  let heroPresets: HeroSkillPresets | undefined;
  let heroStars: Record<string, number> | undefined;
  if (args.heroStars && Object.values(room.state.heroes ?? {}).some(h => h.owner === claim.playerId && h.stars !== undefined)) {
    try { heroStars = await args.heroStars(collectionSeat === true); } catch { return refuse('E_CLAIM_REFUSED', 'E_UNAVAILABLE'); }
  }
  if (args.heroPresets) {
    try { heroPresets = await args.heroPresets(); }
    catch { return refuse('E_CLAIM_REFUSED', 'E_UNAVAILABLE'); }
  }
  // A saved cross-hero pick may refer to a card the pinned room does not support.
  const data = room.liveContext?.().data;
  // A running room may still have the original one-slot scientist.
  const oldScientist = Object.values(room.state.heroes ?? {}).some(hero =>
    hero.owner === claim.playerId && hero.archetype === 'scientist' && hero.grade === 'common');
  if (oldScientist) {
    if (heroStars?.scientist && heroStars.scientist > 1) heroStars = { ...heroStars, scientist: 1 };
    if (heroPresets?.scientist) heroPresets = { ...heroPresets, scientist: [] };
  }
  if (heroPresets && data) {
    heroPresets = Object.fromEntries(Object.entries(heroPresets).map(([hero, picks]) => {
      const { basePool } = heroSkillLayout(hero, data);
      const compatible = picks.map(id => {
        if (id === 'pursuit' && !data.heroAbilities.pursuit) return null;
        if (isHeroCardId(id) && !basePool.includes(id) && (!skillRanks?.[id] || !data.heroAbilities[id])) return null;
        return id;
      });
      return [hero, compatible];
    }));
  }
  const action = seatClaimAction(
    args.matchId,
    claim.playerId,
    room.state.time,
    {
      ...claim.claim,
      ...(skillRanks ? { skillRanks } : {}),
      ...(skillRanks && cardPolicy === 2 ? { innateSkillCards: true } : {}),
      ...(pursuitRank ? { pursuitRank } : {}),
      ...(heroStars ? { heroStars } : {}),
      ...(heroPresets ? { heroPresets } : {}),
      ...(scientists !== undefined ? { scientists } : {}),
    },
    // Поколение кресла: без него заявка нового владельца дедуплится квитанцией
    // предыдущего и молча не применяется (см. `seatClaimAction`).
    room.state.players[claim.playerId]?.freedAt,
  );
  const verdict = room.canApplyAll(room.state, [action], room.state.time);
  if (verdict !== null) return refuse('E_CLAIM_REFUSED', verdict);
  const submitted = await room.submitServerAction(claim.playerId, action);
  if (!submitted.ok) return refuse('E_CLAIM_REFUSED', submitted.code ?? 'E_INTERNAL');
  return { ok: true, playerId: claim.playerId };
}

/** Заявка как ДЕЙСТВИЕ, а не запись в состояние.
 *
 *  Идентификатор детерминирован по (матч, место): повторный вход не создаёт вторую
 *  заявку — квитанции комнаты дедупят её по `id` (та же дисциплина, что у AvA-объявлений
 *  войны), а модуль отклонил бы её и так. Две страховки на разных уровнях, и обе дешёвые.
 *
 *  …но ровно до СМЕНЫ ВЛАДЕЛЬЦА кресла. Место возвращается в оборот двумя путями —
 *  истечением заявки (`seat.release`) и киком администратора (`seat.kick`), — и заявка
 *  СЛЕДУЮЩЕГО игрока совпала бы по id с квитанцией предыдущего: комната вернула бы
 *  кэшированный успех, не применив её. Игрок при этом сидит в кресле по стору, но в
 *  состоянии оно незаявлено — `seat.confirm` отказывает, место не закрепляется и снова
 *  истекает по окну. Поэтому в id входит `freedAt` — отметка последнего освобождения
 *  (см. `gameState.ts`): у каждого владельца кресла свой идентификатор, а повтор
 *  ОДНОГО И ТОГО ЖЕ входа по-прежнему дедуплится. Кресло, которое никто не освобождал,
 *  даёт прежний id — старые матчи и их квитанции не ломаются.
 *
 *  `issuedAt` берётся из игрового времени матча, а не из часов машины: время в действии
 *  попадает в лог реплея, и `Date.now()` сделал бы воспроизведение невоспроизводимым. */
export function seatClaimAction(
  matchId: string,
  playerId: string,
  gameTime: number,
  choice: { faction?: string; scientists?: readonly string[]; heroPresets?: HeroSkillPresets; heroStars?: Record<string, number>; skillRanks?: HeroCardRanks; innateSkillCards?: true; pursuitRank?: number },
  freedAt?: number,
): Action {
  const payload: { faction?: string; scientists?: string[]; heroPresets?: HeroSkillPresets; heroStars?: Record<string, number>; skillRanks?: HeroCardRanks; innateSkillCards?: true; pursuitRank?: number } = {};
  if (choice.skillRanks) {
    payload.skillRanks = choice.skillRanks;
    if (choice.innateSkillCards) payload.innateSkillCards = true;
  }
  if (choice.pursuitRank) payload.pursuitRank = choice.pursuitRank;
  if (choice.heroStars) payload.heroStars = choice.heroStars;
  if (choice.heroPresets) payload.heroPresets = choice.heroPresets;
  if (choice.faction !== undefined) payload.faction = choice.faction;
  if (choice.scientists !== undefined) payload.scientists = [...choice.scientists];
  return {
    id: seatActionId('seat-claim', matchId, playerId, freedAt),
    type: 'seat.claim',
    playerId,
    payload,
    issuedAt: gameTime,
  };
}

/** Идентификатор действия места: (матч, место) плюс метка поколения, если она есть.
 *  Без метки — прежняя форма, чтобы квитанции уже идущих матчей остались валидными. */
function seatActionId(
  kind: 'seat-claim' | 'seat-confirm',
  matchId: string,
  playerId: string,
  generation?: number,
): string {
  const base = `${kind}:${matchId}:${playerId}`;
  return generation === undefined ? base : `${base}:${generation}`;
}

/** Подтверждение места: игрок дошёл до карты (ENTRY-3, правило 6).
 *
 *  Серверное действие — у него нет payload-схемы, поэтому шлюз не пропустит его от
 *  клиента: закрепить за собой место в обход прихода на карту нельзя. Идентификатор
 *  детерминирован по (матч, место), так что реконнекты не плодят заявок — квитанции
 *  дедупят их по `id`, а модуль на повторе просто ничего не делает.
 *
 *  Поколение здесь — момент ЗАЯВКИ (`claimedAt`), по той же причине, что у заявки выше:
 *  после смены владельца кресла подтверждение нового игрока иначе дедуплилось бы
 *  квитанцией предыдущего и место не закрепилось бы никогда. У одного владельца
 *  `claimedAt` не меняется, поэтому реконнекты по-прежнему дедуплятся. */
export function seatConfirmAction(
  matchId: string,
  playerId: string,
  gameTime: number,
  claimedAt?: number,
): Action {
  return {
    id: seatActionId('seat-confirm', matchId, playerId, claimedAt),
    type: 'seat.confirm',
    playerId,
    payload: {},
    issuedAt: gameTime,
  };
}
