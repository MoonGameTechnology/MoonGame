import { t } from '../../localization/runtime';
import { isHeroCardId } from '../../packages/shared-core/src/util/heroCardSkills';
import type { GalacticHeroProgress } from '../../packages/shared-core/src/util/heroSkillPreset';
import { collectionArt } from './collectionArt';
import { cardRankLabel } from './heroCardLabels';
import { esc } from './format';
import { readLocal, writeLocal } from './localStore';

/** An empty collection is different from a guest, an older room or a pending read. */
export function skillRank(id: string, cards?: GalacticHeroProgress[string]) {
  const value = id === 'pursuit' ? cards?.pursuitRank : isHeroCardId(id) ? cards?.skillRanks?.[id] : undefined;
  if (value && cardRankLabel(value)) return value;
  return cards?.skillRanks && (id === 'pursuit' || isHeroCardId(id)) ? 0 : undefined;
}

/** The inner frame is rarity. Four independent arcs track card ranks, clockwise from noon. */
export function skillRing(id: string, rank?: number) {
  const art = collectionArt('skill', id);
  if (rank === undefined) return `<span class="ar-orbit">${art}</span>`;
  const label = rank ? t('arsenal.skills.short', { rank: cardRankLabel(rank) }) : t('arsenal.skills.uncollected');
  const count = rank === 4 ? t('troops.max') : `${rank}/4`;
  const arcs = [0, 1, 2, 3].map(i =>
    `<path transform="rotate(${i * 90} 38 38)" pathLength="1" d="M42 3 A35.23 35.23 0 0 1 73 34"${i < rank ? ' class="earned"' : ''}/>`,
  ).join('');
  return `<span class="ar-orbit" data-skill-id="${esc(id)}" data-skill-rank="${rank}" role="img" aria-label="${esc(label)} · ${esc(count)}">${art}` +
    `<svg viewBox="0 0 76 76" aria-hidden="true">${arcs}</svg></span>`;
}

/** Remember only ranks actually seen. A background refresh, a redraw and a first login
 * are not promotions. This cache is presentation only, never a source of player stats. */
export function skillRingFeedback() {
  let observer: IntersectionObserver | undefined;
  function reset() {
    observer?.disconnect();
    observer = undefined;
  }
  function watch(owner: string, root: Element) {
    reset();
    if (typeof IntersectionObserver === 'undefined') return;
    observer = new IntersectionObserver((entries, current) => {
      if (current !== observer) return;
      for (const { target, intersectionRatio } of entries) {
        if (!target.isConnected || intersectionRatio < 0.6) continue;
        current.unobserve(target);
        const id = target.getAttribute('data-skill-id');
        if (!id) continue;
        const key = owner + '.seen-rank.' + id;
        const rank = Number(target.getAttribute('data-skill-rank'));
        const previous = readLocal(key);
        if (previous === String(rank)) continue;
        writeLocal(key, String(rank));
        if (previous === null || !/^[0-3]$/.test(previous)) continue;
        target.querySelectorAll('.earned').forEach((arc, i) => {
          if (i >= Number(previous)) arc.classList.add('ar-gain');
        });
      }
    }, { threshold: 0.6 });
    root.querySelectorAll('[data-skill-rank]').forEach(ring => observer?.observe(ring));
  }
  return { watch, reset };
}
