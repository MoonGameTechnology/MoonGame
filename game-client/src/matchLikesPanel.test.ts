import { currencyIcon } from './currencyIcons';
import { describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../localization/runtime';
import type { MatchLikesView } from '../../packages/protocol/src/matchLikes';
import {
  createMatchLikesPanel,
  likeCellHtml,
  likesHintHtml,
  type MatchLikesClient,
} from './matchLikesPanel';

const DAY = 24 * 60 * 60 * 1000;
const open: MatchLikesView = {
  open: true,
  until: 1,
  remaining: 2,
  given: ['p2'],
  targets: ['p3'],
  cooldown: { p5: 9 * DAY },
  received: 4,
  reward: 50,
};

describe('likes in the standings (owner 2026-12-02)', () => {
  it('the hint names likes left and the reward; closed says so; nothing when there is nothing', () => {
    setLocale('ru');
    expect(likesHintHtml(open)).toContain('Осталось 2 из 3');
    expect(likesHintHtml(open)).toContain(`+50 ${currencyIcon('sovereigns')} за отметку`);
    expect(likesHintHtml({ ...open, reward: undefined })).not.toContain(`${currencyIcon('sovereigns')}`);
    expect(likesHintHtml({ ...open, open: false })).toContain('Лайки закрыты');
    expect(likesHintHtml(null)).toBe('');
    expect(likesHintHtml({ open: false, remaining: 0, given: [], targets: [], received: 0 })).toBe('');
  });

  it('each cell: received count, liked, a button only for a target, the cooldown in days; names escaped', () => {
    setLocale('ru');
    expect(likeCellHtml({ kind: 'received', n: 4 }, 'p1', 'Me', false)).toContain('4 получено');
    const liked = likeCellHtml({ kind: 'liked' }, 'p2', 'Orion', false);
    expect(liked).toMatch(/disabled aria-pressed="true"/);
    expect(liked).not.toContain('data-es="like"');
    const can = likeCellHtml({ kind: 'can' }, 'p3', '<b>x</b>', false);
    expect(can).toContain('data-es="like" data-seat="p3"');
    expect(can).toContain('&lt;b&gt;x&lt;/b&gt;');
    expect(can).not.toContain('<b>x</b>');
    expect(likeCellHtml({ kind: 'can' }, 'p3', 'x', true)).toContain(' disabled');
    expect(likeCellHtml({ kind: 'cooldown', days: 9 }, 'p5', 'x', false)).toContain('снова через 9 д');
    expect(likeCellHtml({ kind: 'none' }, 'p4', 'x', false)).toBe('');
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
    await vi.waitFor(() => expect(panel.cell('p3', 'p1', 'Vega', 0)).toContain('data-es="like"'));
    expect(panel.cell('p5', 'p1', 'Halcyon', 0)).toContain('снова через 9 д');
    expect(panel.cell('p1', 'p1', 'Me', 0)).toContain('4 получено');
    panel.like('p9'); // not a target
    panel.like('p3');
    panel.like('p3'); // busy
    expect(client.like).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(panel.hint()).toContain('Осталось 1 из 3'));
    expect(panel.cell('p3', 'p1', 'Vega', 0)).toContain('aria-pressed="true"');
    const refusing: MatchLikesClient = {
      read: vi.fn().mockResolvedValue(open),
      like: vi.fn().mockResolvedValue({ error: 'E_COOLDOWN' }),
    };
    const other = createMatchLikesPanel(() => 'm1', refusing, changed);
    other.show(true);
    await vi.waitFor(() => expect(other.hint()).toContain('Осталось 2 из 3'));
    other.like('p3');
    await vi.waitFor(() => expect(other.note()).toContain('снова через 14 дней'));
  });
});
