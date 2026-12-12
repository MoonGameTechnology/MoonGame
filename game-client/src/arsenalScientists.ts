import { t, tData } from '../../localization/runtime';
import { collectionArt } from './collectionArt';
import { collectionRarity } from './arsenalRarity';
import { data } from './gameData';
import { esc } from './format';
import { sciInfluenceText } from './sciPick';
import { branchLabel } from './techTreeModel';

export function scientistTile(id: string, selected: boolean, wide: boolean): string {
  const name = tData(data.scientists[id]!.name);
  const rarity = collectionRarity('scientist', id);
  return `<button type="button" class="ar-tile ar-sc" data-ar-scientist="${esc(id)}" style="--rar:${rarity.color}" ${wide ? `aria-pressed="${selected}"` : 'aria-haspopup="dialog"'}>
    <span class="ar-art">${collectionArt('scientist', id)}</span><span class="ar-nm">${esc(name)}</span>
    ${rarity.label}</button>`;
}

export function scientistDetail(id?: string): string {
  const def = id && data.scientists[id];
  if (!id || !def) return '';
  const rarity = collectionRarity('scientist', id);
  return `<article class="ar-hero-detail ar-scientist-detail" style="--rar:${rarity.color}"><header>${collectionArt('scientist', id)}
    <div><small>${esc(t('gw.graduation.scientist'))}</small><h3 id="ar-dt-title">${esc(tData(def.name))}</h3>${rarity.label}</div></header>
    <p>${esc(t(def.description ?? ''))}</p><p>${esc(sciInfluenceText(id, data, branchLabel))}</p>
    <p class="ar-note">${esc(t('collection.scientist.note'))}</p></article>`;
}
