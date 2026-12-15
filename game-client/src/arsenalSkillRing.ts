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

/** Draw the insignia in the same 76-unit frame in the grid, slots and dialog.
 * Mirrored pieces need no ids shared between copies of an open skill. */
const wing = `
  <path fill="#03111a" stroke="#03111a" stroke-width="2.7" d="M1 51L32 62L34 73L15 69Z"/>
  <path fill="#ffe59a" d="M1 51L32 61L32 65.3L6 57Z"/>
  <path fill="#ffca59" d="M8 59.5L32 66.5L33 69.5L13 65Z"/>
  <path fill="#f3a332" d="M14.8 67L33 70.7L34 73.3L20 71.2Z"/>
  <path stroke="#fff9cc" stroke-width=".9" d="M2 51.8L31 61.2M9 60.2L31 66.8M16 67.7L32 71"/>`;
const mastery = `<g class="ar-mastery" stroke-linejoin="round">
  <g class="ar-wings">${wing}<g transform="translate(76 0) scale(-1 1)">${wing}</g></g>
  <g class="ar-crystal">
    <path d="M38 56 48 66.5 38 77 28 66.5Z" stroke="#04121a" stroke-width="2" fill="#ffca59"/>
    <path d="M38 57.8 46.5 66.5 38 75.4 29.5 66.5Z" stroke="#fff2b6" stroke-width=".7" fill="#0c2532"/>
    <path d="M38 60 43.6 66.5 38 73 32.4 66.5Z" fill="#27dcef"/>
    <path d="M38 60 38 66.5H32.4Z" fill="#ecffff"/>
    <path d="M38 73V66.5H43.6Z" fill="#038ab0"/>
    <path d="M38 62.5 40 66.5 38 70 36 66.5Z" fill="#d2ffff"/>
  </g>
</g>`;

function rankInsignia(rank: number) {
  if (rank === 4) return mastery;
  if (!rank) return '';
  const numeral = Array.from({ length: rank }, (_, i) => `M${38 + (i - (rank - 1) / 2) * 5.5} 64V72`).join('');
  return `<g class="ar-rank-sign"><path d="M22 66 26 60H50L54 66 50 76H26Z"/>
    <path d="${numeral}" stroke="var(--sf-hi)" stroke-width="2.35" stroke-linecap="square" fill="none"/></g>`;
}

export function skillRing(id: string, rank?: number) {
  const art = collectionArt('skill', id);
  if (rank === undefined) return `<span class="ar-orbit">${art}</span>`;
  const label = rank ? t('arsenal.skills.short', { rank: cardRankLabel(rank) }) : t('arsenal.skills.uncollected');
  const count = rank === 4 ? t('troops.max') : `${rank}/4`;
  const arcs = [0, 1, 2, 3].map(i =>
    `<path transform="rotate(${i * 90} 38 38)" pathLength="1" d="M42 3 A35.23 35.23 0 0 1 73 34"${i < rank ? ' class="earned"' : ''}/>`,
  ).join('');
  return `<span class="ar-orbit" data-skill-id="${esc(id)}" data-skill-rank="${rank}" role="img" aria-label="${esc(label)} · ${esc(count)}">${art}` +
    `<svg viewBox="0 0 76 76" aria-hidden="true"><g class="ar-rank-arcs">${arcs}</g>${rankInsignia(rank)}</svg></span>`;
}

/** Several copies can arrive between visits. Wait for the last new arc before
 * revealing the wings. Remove animation classes so hiding the tab can't replay it. */
function playPromotion(target: HTMLElement, previous: number) {
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const gained = [...target.querySelectorAll<SVGPathElement>('.earned')].slice(previous);
  const last = target.querySelector('.ar-wings') ?? gained.at(-1);
  if (!last || !gained.length) return;
  const stagger = 180;
  gained.forEach((arc, i) => {
    arc.style.animationDelay = `${i * stagger}ms`;
    arc.classList.add('ar-gain');
  });
  target.style.setProperty('--ar-last-delay', `${(gained.length - 1) * stagger}ms`);
  target.classList.add('ar-promoted');
  function finish() {
    target.classList.remove('ar-promoted');
    target.style.removeProperty('--ar-last-delay');
    for (const arc of gained) {
      arc.classList.remove('ar-gain');
      arc.style.removeProperty('animation-delay');
    }
    last?.removeEventListener('animationend', finish);
    last?.removeEventListener('animationcancel', finish);
  }
  last.addEventListener('animationend', finish);
  last.addEventListener('animationcancel', finish);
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
        if (!(target instanceof HTMLElement) || !target.isConnected || intersectionRatio < 0.6) continue;
        current.unobserve(target);
        const id = target.getAttribute('data-skill-id');
        if (!id) continue;
        const key = owner + '.seen-rank.' + id;
        const rank = Number(target.getAttribute('data-skill-rank'));
        const previous = readLocal(key);
        if (previous === String(rank)) continue;
        writeLocal(key, String(rank));
        if (previous === null || !/^[0-3]$/.test(previous) || rank <= Number(previous)) continue;
        playPromotion(target, Number(previous));
      }
    }, { threshold: 0.6 });
    root.querySelectorAll('[data-skill-rank]').forEach(ring => observer?.observe(ring));
  }
  return { watch, reset };
}
