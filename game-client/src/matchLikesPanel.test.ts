import { describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../localization/runtime';
import type { MatchLikesView } from '../../packages/protocol/src/matchLikes';
import { createMatchLikesPanel, matchLikesHtml, type MatchLikesClient } from './matchLikesPanel';

const name = (seat: string) => ({ p2: 'Orion', p3: '<b>x</b>' })[seat] ?? seat;
const open: MatchLikesView = {
  open: true,
  until: 1,
  remaining: 2,
  given: ['p2'],
  targets: ['p3'],
  received: 4,
  reward: 50,
};

describe('likes on the result panel (owner 2026-12-02)', () => {
  it('lists liked players first, then those still possible; the receiver sees only a count', () => {
    setLocale('ru');
    const html = matchLikesHtml(open, name, false, '');
    expect(html).toContain('Лайков: 2 из 3');
    expect(html).toContain('Вам: +4');
    expect(html).toContain('За лайк: +50 ◆');
    expect(matchLikesHtml({ ...open, open: false }, name, false, '')).not.toContain('За лайк');
    expect(html.indexOf('data-seat="p2"')).toBeLessThan(html.indexOf('data-seat="p3"'));
    expect(html).toMatch(/data-seat="p2" disabled aria-pressed="true"/);
    expect(html).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(html).not.toContain('<b>x</b>');
  });
  it('nothing for a match with no likes to give or received; closed shows what was given', () => {
    setLocale('ru');
    expect(matchLikesHtml(null, name, false, '')).toBe('');
    expect(
      matchLikesHtml(
        { open: false, remaining: 0, given: [], targets: [], received: 0 },
        name,
        false,
        '',
      ),
    ).toBe('');
    const closed = matchLikesHtml({ ...open, open: false, targets: [] }, name, false, '');
    expect(closed).toContain('Лайки закрыты');
    expect(closed).not.toContain('data-seat="p3"');
  });
  it('a press sends one like, repaints with the answer and names a refusal', async () => {
    setLocale('ru');
    const after: MatchLikesView = { ...open, remaining: 1, given: ['p2', 'p3'], targets: [] };
    const client: MatchLikesClient = {
      read: vi.fn().mockResolvedValue(open),
      like: vi.fn().mockResolvedValue(after),
    };
    const changed = vi.fn();
    const panel = createMatchLikesPanel(() => 'm1', client, changed);
    panel.show(true);
    await vi.waitFor(() => expect(panel.html(name)).toContain('data-seat="p3"'));
    panel.like('p9'); // not a target
    panel.like('p3');
    panel.like('p3'); // busy
    expect(client.like).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(panel.html(name)).toContain('Лайков: 1 из 3'));
    const refusing: MatchLikesClient = {
      read: vi.fn().mockResolvedValue(open),
      like: vi.fn().mockResolvedValue({ error: 'E_COOLDOWN' }),
    };
    const other = createMatchLikesPanel(() => 'm1', refusing, changed);
    other.show(true);
    await vi.waitFor(() => expect(other.html(name)).toContain('data-seat="p3"'));
    other.like('p3');
    await vi.waitFor(() => expect(other.html(name)).toContain('снова через 14 дней'));
  });
});
