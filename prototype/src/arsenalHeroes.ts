import { t, tData } from '../../localization/runtime';
import { heroPortraitHtml } from '../../packages/client/src/heroPortraits';
import { data } from './gameData';
import { esc } from './format';

/** Каталог не выдаёт героя аккаунту: в Galactic War состав определяется партией. */
export function arsenalHeroesHtml(selected: string | undefined, wide: boolean): string {
  const roster = Object.entries(data.heroes).filter(([, hero]) => !hero.boss);
  const id = roster.some(([id]) => id === selected) ? selected! : roster[0]?.[0];
  const cards = roster
    .map(
      ([key, def]) =>
        `<button type="button" class="ar-hero" data-ar-hero="${esc(key)}" ${wide ? `aria-pressed="${key === id}"` : 'aria-haspopup="dialog"'}>${heroPortraitHtml(key)}<b>${esc(tData(def.name))}</b></button>`,
    )
    .join('');
  return `<div class="ar-main ar-heroes"><div class="ar-hero-roster" role="tabpanel">${cards}</div>` +
    (wide && id ? `<aside class="ar-detail">${arsenalHeroDetailHtml(id)}</aside>` : '') + '</div>';
}

export function arsenalHeroDetailHtml(id: string | undefined): string {
  const hero = id && data.heroes[id];
  if (!hero || hero.boss) return '';
  const skills = [...(hero.startAbilities ?? []), ...(hero.startPassives ?? [])]
    .flatMap((key) => {
      const def = data.heroAbilities[key] ?? data.heroPassives[key];
      return def
        ? [
            `<details class="ar-hero-skill"><summary>${esc(tData(def.name))}</summary><p>${esc(t(def.description ?? ''))}</p></details>`,
          ]
        : [];
    })
    .join('');
  return `<article class="ar-hero-detail"><header>${heroPortraitHtml(id)}<h3 id="ar-dt-title">${esc(tData(hero.name))}</h3></header><p>${esc(t(hero.description ?? ''))}</p>
      <h4>${t('arsenal.heroes.skills')}</h4><div class="ar-hero-skills">${skills}</div>
      <div class="ar-hero-match"><p>${t('arsenal.heroes.match')}</p><button type="button" data-ar-hero-match>${t('arsenal.heroes.open-match')}</button></div>
    </article>`;
}
