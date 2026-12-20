/** Hero grades, lowest → highest. The slot count is the number of module slots. */
export type HeroGrade = 'common' | 'rare' | 'legendary' | 'main';
export interface HeroGradeDef {
  name: string;
  slots: number;
  icon: string;
}
export const HERO_GRADES: Record<HeroGrade, HeroGradeDef> = {
  common: { name: 'hero.grade.common', slots: 1, icon: '◦' },
  rare: { name: 'hero.grade.rare', slots: 2, icon: '◈' },
  legendary: { name: 'hero.grade.legendary', slots: 3, icon: '★' },
  main: { name: 'hero.grade.main', slots: 4, icon: '♛' },
};
/** Module slots a grade grants (degrades to 1 on an unknown grade). */
export function heroSlots(grade: HeroGrade): number {
  return HERO_GRADES[grade]?.slots ?? 1;
}

/** A hero in the roster: a name + grade (fixes the slot count) + ability slots (id or
 *  null), one entry per grade slot. The base +5% combat aura is implicit on every hero. */
export interface HeroLoadout {
  name: string;
  grade: HeroGrade;
  abilities: (string | null)[];
}

/** The default roster: the main hero (renamed to the player's callsign) + one of each
 *  other grade, so all four rarities are represented until hero acquisition lands.
 *
 *  У трансгуманистов (командир, авангард) ОДИН слот намеренно пуст: «Коридор» больше не
 *  выдаётся на старте, его открывает узел дерева `overclocked_helm`, и грант ложится
 *  ровно в этот слот. Так бюджет слотов сходится: прокачал — заполнил. */
export const DEFAULT_HEROES: HeroLoadout[] = [
  { name: 'hero.arch.commander', grade: 'main', abilities: ['rally', 'scan', 'bulwark', null] },
  { name: 'hero.arch.destroyer', grade: 'legendary', abilities: ['annihilate', 'scan', 'recall'] },
  { name: 'hero.arch.vanguard', grade: 'rare', abilities: ['rally', null] },
  { name: 'hero.arch.warden', grade: 'common', abilities: ['bulwark'] },
];
