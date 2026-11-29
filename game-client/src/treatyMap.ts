import { isForkSite, knownOwner, type GameState } from '../../packages/shared-core/src/index';
import type { TreatySide } from '../../packages/shared-core/src/state/treaties';
import { esc } from './format';
import { t } from '../../localization/runtime';

export function provinceMap(
  s: GameState,
  me: string,
  owner: string,
  place: (id: string) => string,
  grant: TreatySide['passage'],
  edit: boolean,
): string {
  const nodes = Object.values(s.planets).filter((p) => !isForkSite(p));
  if (!nodes.length) return '';
  const xs = nodes.map((p) => p.position.x),
    ys = nodes.map((p) => p.position.y);
  const x = Math.min(...xs),
    y = Math.min(...ys);
  const w = Math.max(...xs) - x || 1,
    h = Math.max(...ys) - y || 1;
  const r = Math.max(w, h) / 48;
  const eligible = new Set(nodes.filter((p) => knownOwner(s, me, p.id) === owner).map((p) => p.id));
  // Both participants may inspect named provinces even outside their current vision.
  const selected = new Set(grant?.provinces ?? (grant ? eligible : []));
  if (owner !== me) for (const id of selected) eligible.add(id);
  const links = nodes
    .flatMap((p) =>
      (p.links ?? []).flatMap((id) => {
        const to = s.planets[id];
        return !to || isForkSite(to) || id <= p.id
          ? []
          : [
              `<line x1="${p.position.x}" y1="${p.position.y}" x2="${to.position.x}" y2="${to.position.y}"/>`,
            ];
      }),
    )
    .join('');
  const dots = nodes
    .map(
      (
        p,
      ) => `<circle cx="${p.position.x}" cy="${p.position.y}" r="${r}" class="${eligible.has(p.id) ? 'eligible' : ''} ${selected.has(p.id) ? 'selected' : ''}"
    ${edit && eligible.has(p.id) ? `data-node="${esc(p.id)}"` : ''}><title>${esc(place(p.id))}</title></circle>`,
    )
    .join('');
  const choices = Array.from(eligible).sort((a, b) => place(a).localeCompare(place(b)));
  return (
    `<svg class="tr-map" role="img" aria-label="${esc(t('treaty.map'))}" viewBox="${x - r * 2} ${y - r * 2} ${w + r * 4} ${h + r * 4}">${links}${dots}</svg>` +
    (edit
      ? `<div class="tr-provinces">${choices.map((id) => `<label><input type="checkbox" name="province" value="${esc(id)}" ${selected.has(id) ? 'checked' : ''}>${esc(place(id))}</label>`).join('') || esc(t('treaty.no-provinces'))}</div>`
      : '')
  );
}
