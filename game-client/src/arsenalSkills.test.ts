import { expect, it } from 'vitest';
import { t } from '../../localization/runtime';
import { arsenalSkillIds, skillInfoHtml, skillTile } from './arsenalSkills';
import { arsenalHeroDetailHtml } from './arsenalHeroes';
import { escortText } from './heroCardLabels';

const collection = (id: string, rank: number) => ({
  commander: { stars: 2, skillRanks: id !== 'pursuit' && rank ? { [id]: rank } : {}, pursuitRank: id === 'pursuit' ? rank : 0 },
});

it('matches the four arcs on the tile, hero and dialog to the account rank', () => {
  for (const id of arsenalSkillIds) {
    for (let rank = 0; rank <= 4; rank++) {
      const progress = collection(id, rank);
      const html = skillInfoHtml(id, progress);
      for (const view of [skillTile(id, progress), html]) {
        expect(view.match(/pathLength="1"/g)).toHaveLength(4);
        expect(view.includes('class="ar-rank-sign"')).toBe(rank > 0 && rank < 4);
        expect(view.includes('class="ar-wings"')).toBe(rank === 4);
        expect(view.match(/class="earned"/g) ?? []).toHaveLength(rank);
      }
      const [compact, expanded] = html.split('<details>');
      expect(compact?.includes(t('arsenal.skills.maximum', { rank: 'IV' }))).toBe(rank === 4);
      expect(compact?.includes(t('arsenal.skills.next'))).toBe(rank < 4);
      expect(expanded?.match(/<dt>/g)).toHaveLength(4);
      expect(expanded?.includes(t('arsenal.skills.how'))).toBe(rank < 4);
    }
  }
  const max = arsenalHeroDetailHtml('commander', { heroProgress: collection('rally_beacon', 4) });
  expect(max).toContain('class="ar-wings"');
  const hero = arsenalHeroDetailHtml('commander', { heroProgress: collection('rally_beacon', 3) });
  expect(hero).toContain('data-skill-id="rally_beacon" data-skill-rank="3"');
});

it('keeps current and next values outside the collapsed table, including the rank IV escort', () => {
  const compact = (id: string, rank: number) => skillInfoHtml(id, collection(id, rank)).split('<details>')[0]!;
  const beacon = compact('rally_beacon', 2);
  expect(beacon).toMatch(/\+9%.*→ III.*\+10%/);
  expect(beacon).not.toContain('+8%');
  expect(compact('vanguard_impulse', 2)).not.toContain(escortText('vanguard_impulse'));
  expect(compact('vanguard_impulse', 3)).toContain(escortText('vanguard_impulse'));
  expect(compact('vanguard_impulse', 4)).toContain(escortText('vanguard_impulse'));
});

it('does not present an unknown collection as rank zero or predict a guest’s next reward', () => {
  expect(skillTile('pursuit')).not.toContain('data-skill-rank');
  expect(skillInfoHtml('rally')).not.toContain(t('arsenal.skills.next'));
  expect(skillInfoHtml('rally', collection('rally', 0))).toContain(t('arsenal.skills.uncollected'));
});
