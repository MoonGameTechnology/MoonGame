import { deliverMail } from '../accountMail';
import { emptyMetaEconomyAccount } from '../metaEconomyStore';
import { iso, players, requireThat, touch, verified, type Plan, type World } from './model';

export function inWindow(p: Plan, time: number) {
  return Date.parse(p.config.startsAt) <= time && time < Date.parse(p.config.endsAt);
}
function pending(p: Plan, id: string) {
  return (
    !p.delivered.includes(id) && (p.earned.includes(id) || Boolean(p.participants[id]?.length))
  );
}
function deliver(w: World, p: Plan, id: string, now: number) {
  const wallet = w.wallets[id];
  const c = p.config;
  requireThat(
    'reward' in c &&
      wallet &&
      p.targets.includes(id) &&
      !p.delivered.includes(id) &&
      p.reserved >= c.reward.perAccount,
    'E_BUDGET',
    409,
  );
  const account = { ...emptyMetaEconomyAccount(), mailbox: wallet.mailbox };
  deliverMail(account, {
    id: p.id,
    source: 'compensation',
    subject: c.kind === 'event' ? c.title.ru : c.subject.ru,
    at: now,
    sovereigns: 0,
    warrants: c.reward.perAccount,
  });
  wallet.mailbox = account.mailbox;
  p.delivered.push(id);
  p.reserved -= c.reward.perAccount;
}
// The UTC window opens independently of the scheduler's five-second cadence.
function enabled(p: Plan) {
  return p.state === 'scheduled' || p.state === 'running';
}
export function runBatch(w: World, now: number, key: Buffer) {
  if (w.safety.frozen) return;
  let slots = 2;
  for (const p of w.plans) {
    if (!['scheduled', 'running', 'settling'].includes(p.state)) continue;
    requireThat(verified(p, key), 'E_FORBIDDEN', 403);
    const c = p.config;
    if (now < Date.parse(c.startsAt)) continue;
    const before = p.state;
    const reserved = p.reserved;
    const count = p.delivered.length;
    if (p.state === 'scheduled') p.state = 'running';
    if (now >= Date.parse(c.endsAt) && p.state !== 'settling') {
      p.state = c.kind === 'event' ? 'settling' : 'completed';
    }
    if (p.state !== 'completed' && 'reward' in c) {
      const due = c.kind === 'event' ? p.earned : p.targets;
      for (const id of due) {
        if (!slots) break;
        if (p.delivered.includes(id)) continue;
        deliver(w, p, id, now);
        slots--;
      }
      if (c.kind === 'compensation' && p.delivered.length === p.targets.length)
        p.state = 'completed';
      if (p.state === 'settling') {
        const outstanding = p.targets.filter((id) => pending(p, id)).length;
        p.reserved = outstanding * c.reward.perAccount;
        if (!outstanding) p.state = 'completed';
      }
    }
    if (p.state === 'completed') p.reserved = 0;
    if (before !== p.state || count !== p.delivered.length || reserved !== p.reserved)
      touch(p, now);
  }
}
// Internal server facts only. No player endpoint accepts match outcomes.
export interface Participation {
  player: string;
  match: string;
  createdAt: number;
  firstJoinedAt: number;
  officialPvp: boolean;
  human: boolean;
}
export function enter(w: World, fact: Participation, now: number, key: Buffer) {
  if (
    w.safety.frozen ||
    !fact.officialPvp ||
    !fact.human ||
    fact.createdAt > fact.firstJoinedAt ||
    fact.firstJoinedAt > now
  )
    return;
  for (const p of w.plans) {
    if (
      p.config.kind !== 'event' ||
      !(enabled(p) || (p.pause?.scope === 'grants' && p.pause.prior !== 'settling')) ||
      !verified(p, key) ||
      !p.targets.includes(fact.player) ||
      !inWindow(p, fact.createdAt) ||
      !inWindow(p, fact.firstJoinedAt) ||
      !inWindow(p, now)
    )
      continue;
    const matches = (p.participants[fact.player] ??= []);
    if (!matches.includes(fact.match)) matches.push(fact.match);
  }
}
export function finish(
  w: World,
  match: string,
  player: string,
  active: boolean,
  won: boolean,
  key: Buffer,
) {
  for (const p of w.plans) {
    const matches = p.participants[player];
    if (p.config.kind !== 'event' || !matches?.includes(match) || !verified(p, key)) continue;
    if (
      active &&
      (p.config.condition === 'eligible_pvp_finish' || won) &&
      !p.earned.includes(player)
    )
      p.earned.push(player);
    p.participants[player] = matches.filter((id) => id !== match);
  }
}
export function rotation(w: World, series: string, now: number, key: Buffer) {
  if (w.safety.frozen) return;
  const p = w.plans.find(
    (plan) =>
      plan.config.kind === 'rotation' &&
      plan.config.seriesId === series &&
      enabled(plan) &&
      inWindow(plan, now) &&
      verified(plan, key),
  );
  if (p?.config.kind === 'rotation') return { ...p.config };
  return undefined;
}
export function feed(
  w: World,
  player: string,
  lang: 'ru' | 'en',
  templates: string[],
  now: number,
  key: Buffer,
) {
  requireThat(players.includes(player), 'E_SESSION', 401);
  const available = w.plans.filter(
    (p) => p.targets.includes(player) && p.signature && verified(p, key),
  );
  const visible = (feature: string) =>
    !available.some(
      (p) =>
        p.config.kind === 'feature' &&
        p.config.key === feature &&
        !p.config.enabled &&
        enabled(p) &&
        inWindow(p, now),
    );
  const cards = [];
  for (const p of available) {
    const c = p.config;
    if (c.kind !== 'event' && c.kind !== 'announcement') continue;

    const template = c.kind + '_v1';
    if (!templates.includes(template) || p.hidden || p.state === 'cancelled') continue;
    const delivered = p.delivered.includes(player);
    const waiting = pending(p, player);
    if (p.state === 'paused' && p.pause?.scope === 'all' && !waiting && !delivered) continue;
    if (!inWindow(p, now) && now >= Date.parse(c.endsAt) && !waiting && !delivered) continue;
    if (c.kind === 'event' && !visible('hub_event_tile') && !waiting && !delivered) continue;
    if (p.state === 'settling' && !waiting && !delivered) continue;
    const status = delivered
      ? 'reward_sent'
      : waiting
        ? 'pending_result'
        : p.state === 'paused' && p.pause?.scope !== 'grants'
          ? 'paused'
          : now < Date.parse(c.startsAt)
            ? 'upcoming'
            : inWindow(p, now)
              ? 'active'
              : 'ended';
    const action = delivered
      ? 'mailbox'
      : status !== 'active'
        ? 'none'
        : c.kind === 'event'
          ? 'matches'
          : c.action;
    cards.push({
      priority: waiting
        ? 3
        : c.kind === 'announcement' && c.pinned && visible('hub_news_pin')
          ? 2
          : delivered
            ? 0
            : 1,
      data: {
        id: p.id,
        template,
        title: c.title[lang],
        body: c.body[lang],
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        status,
        action,
        ...(c.kind === 'event'
          ? {
              warrants: c.reward.perAccount,
              progress: { current: delivered || p.earned.includes(player) ? 1 : 0, target: 1 },
            }
          : {}),
      },
    });
  }
  return {
    serverTime: iso(now),
    revision: w.revision,
    cards: cards
      .sort((a, b) => b.priority - a.priority)
      .slice(0, 12)
      .map((c) => c.data),
  };
}
