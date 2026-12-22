import { diplomaticOwner } from '../packages/shared-core/src/state/knownOwner';
import { viewCoverage } from '../packages/shared-core/src/state/visibility';
import { isForkSite } from '../packages/shared-core/src/state/forkSite';
import type { GameData } from '../packages/shared-core/src/data/schemas';
import { STANCE_RANK } from '../packages/shared-core/src/state/diplomacy';
import type { DiplomaticStance, GameState } from '../packages/shared-core/src/state/gameState';

export type DiploSort = 'name' | 'worlds' | 'stance';
export interface DiploSortOrder {
  key: DiploSort;
  direction: 'asc' | 'desc';
}
export interface DiploParticipant {
  id: string;
  name: string;
  kind: 'human' | 'ai';
  worlds: number;
  /** Your own seat has no diplomatic stance towards itself. */
  stance: DiplomaticStance | null;
}
export interface DiploRosterOptions {
  sort: DiploSortOrder;
  query: string;
  stances: ReadonlySet<DiplomaticStance>;
  kinds: ReadonlySet<'human' | 'ai'>;
  locale: string;
}

/** A second press reverses the order; a new column starts in its useful direction. */
export function nextDiploSort(current: DiploSortOrder, key: DiploSort): DiploSortOrder {
  return {
    key,
    direction:
      current.key === key
        ? current.direction === 'asc'
          ? 'desc'
          : 'asc'
        : key === 'worlds'
          ? 'desc'
          : 'asc',
  };
}

/** Pure presentation decision. Includes your own seat in name/province ordering. */
export function selectDiploRoster(
  participants: readonly DiploParticipant[],
  options: DiploRosterOptions,
): DiploParticipant[] {
  const fold = (value: string): string => value.normalize('NFKC').toLocaleLowerCase(options.locale);
  const terms = fold(options.query.trim()).split(/\s+/).filter(Boolean);
  const compare = new Intl.Collator(options.locale, { numeric: true, sensitivity: 'base' }).compare;
  const byName = (a: DiploParticipant, b: DiploParticipant): number =>
    compare(a.name, b.name);
  const direction = options.sort.direction === 'asc' ? 1 : -1;
  return participants
    .filter((row) => {
      if (options.stances.size && (!row.stance || !options.stances.has(row.stance))) return false;
      if (options.kinds.size && !options.kinds.has(row.kind)) return false;
      const text = fold(row.name);
      return terms.every((term) => text.includes(term));
    })
    .sort((a, b) => {
      const primary =
        options.sort.key === 'name'
          ? byName(a, b)
          : options.sort.key === 'worlds'
            ? a.worlds - b.worlds
            : (a.stance ? STANCE_RANK[a.stance] : -1) - (b.stance ? STANCE_RANK[b.stance] : -1);
      return primary * direction || byName(a, b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    });
}

/** Net worlds are already projected. Solo worlds must be counted through the viewer's sensors and memory. */
export function worldCounts(s: GameState, me: string, net: boolean, data: GameData): Record<string, number> {
  const projected = net || s.match.status === 'ended';
  const live = projected ? undefined : viewCoverage(s, me, data).identify;
  const memory = projected || s.fog ? s : { ...s, fog: {} };
  const worlds: Record<string, number> = Object.create(null);
  for (const p of Object.values(s.planets)) {
    if (isForkSite(p)) continue;
    const owner = live?.has(p.id) || s.match.status === 'ended' ? p.owner : diplomaticOwner(memory, me, p.id);
    if (owner) worlds[owner] = (worlds[owner] ?? 0) + 1;
  }
  return worlds;
}
