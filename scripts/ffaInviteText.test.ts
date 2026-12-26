import { expect, it } from 'vitest';
import { invitation } from '../packages/server/src/ffaInvites';
import { rotationSettings } from '../packages/server/src/ffaRotation';
import { renderInvite } from './ffaInviteText';

it('renders thirty different short English invitations with a separate translation', () => {
  const firstMonth = new Set<string>();
  for (const map_id of ['ffa-14', 'ffa-20'] as const) {
    const hooks = new Set<string>();
    for (let generation = 1; generation <= 30; generation++) {
      const { scale: speed, explore } = rotationSettings(map_id, generation);
      const post = renderInvite(
        invitation({ map_id, match_id: '12345678', speed, explore, generation }),
      );
      expect(post.text).toContain('https://playaverion.com/game/12345678');
      hooks.add(post.text.split('\n')[0]!);
      if (generation <= 15) firstMonth.add(post.text.split('\n')[0]!);
      expect(post.text.length).toBeLessThanOrEqual(280);
      expect(post.text).toContain(explore ? 'Exploration on' : 'Charted map');
      expect(post.text).not.toMatch(/[а-я]/i);
      expect(post.translation).toContain('Войти');
    }
    expect(hooks.size).toBe(30);
  }
  expect(firstMonth.size).toBe(30);
});
