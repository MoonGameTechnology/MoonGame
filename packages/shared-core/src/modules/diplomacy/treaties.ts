import type { ModuleSetupApi, HandlerContext } from '../../kernel/module';
import { getStance, pairKey, offerKey, pairHas, offerInvolves } from '../../state/diplomacy';
import {
  embargoSchema,
  goodsBlocked,
  treatySchema,
  type TreatySide,
  type Treaty,
} from '../../state/treaties';
import { canAfford, payCost, refundCost } from '../../util/treasury';
import { isTradable } from '../../data/marketGoods';
import { isForkSite } from '../../state/forkSite';
import { knownOwner } from '../../state/knownOwner';

function seats(h: HandlerContext, from: string, to: string): void {
  if (
    from === to ||
    h.state.players[from]?.status !== 'active' ||
    h.state.players[to]?.status !== 'active'
  )
    h.reject('E_FORBIDDEN');
}
function terms(
  h: HandlerContext,
  side: TreatySide,
  owner: string,
  viewer: string,
  disclosed?: readonly string[] | null,
): void {
  const provinces = side.passage?.provinces;
  if (
    provinces &&
    (new Set(provinces).size !== provinces.length ||
      provinces.some(
        (id) =>
          isForkSite(h.state.planets[id]) ||
          ((viewer === owner ? h.state.planets[id]?.owner : knownOwner(h.state, viewer, id)) !==
            owner &&
            !disclosed?.includes(id)),
      ))
  )
    h.reject('E_BAD_PAYLOAD');
  if (
    side.payment &&
    !isTradable(h.ctx.data, side.payment.resource) &&
    side.payment.resource !== 'credits'
  )
    h.reject('E_BAD_PAYLOAD');
}
function checkPayment(h: HandlerContext, side: TreatySide, from: string, to: string): void {
  if (!side.payment) return;
  const { resource, amount } = side.payment;
  if (goodsBlocked(h.state, from, to, resource)) h.reject('E_EMBARGO');
  if (!canAfford(h.state.players[from]!.resources, { [resource]: amount }))
    h.reject('E_INSUFFICIENT');
}
function transfer(h: HandlerContext, side: TreatySide, from: string, to: string): void {
  if (!side.payment) return;
  const cost = { [side.payment.resource]: side.payment.amount };
  payCost(h.state.players[from]!.resources, cost);
  refundCost(h.state.players[to]!.resources, cost);
}
export function closeTreaties(rows: Treaty[] = []): void {
  for (const row of rows) {
    if (row.status === 'active' || row.status === 'pending') row.status = 'ended';
  }
}
export function registerTreaties(api: ModuleSetupApi): void {
  api.on('player.eliminated', (event, h) => {
    const { playerId } = event.payload as { playerId: string };
    for (const [key, rows] of Object.entries(h.state.treaties ?? {}))
      if (pairHas(key, playerId)) closeTreaties(rows);
    const rules = h.state.resourceEmbargoes;
    if (rules) {
      for (const key of Object.keys(rules)) if (offerInvolves(key, playerId)) delete rules[key];
      if (!Object.keys(rules).length) delete h.state.resourceEmbargoes;
    }
  });
  api.onAction('diplomacy.treaty', (action, h) => {
    const parsed = treatySchema.safeParse(action.payload);
    if (!parsed.success) return h.reject('E_BAD_PAYLOAD');
    const p = parsed.data;
    const from = action.playerId;
    const to = p.target;
    seats(h, from, to);
    if (getStance(h.state, from, to) === 'war') return h.reject('E_FORBIDDEN');
    const key = pairKey(from, to);
    const rows = h.state.treaties?.[key] ?? [];
    if (p.op === 'offer') {
      const old = rows.find((row) => row.status === 'pending');
      if (old?.id !== p.replaces) return h.reject('E_NO_OFFER');
      if (!(p.give.passage || p.give.payment || p.request.passage || p.request.payment))
        return h.reject('E_BAD_PAYLOAD');
      terms(h, p.give, from, from);
      const disclosed = old?.from === to ? old.give.passage?.provinces : undefined;
      terms(h, p.request, to, from, disclosed);
      if (old) old.status = 'replaced';
      const id = (rows.at(-1)?.id ?? 0) + 1;
      // Retain the current agreement even after a long run of unsuccessful negotiations.
      if (rows.length >= 32)
        rows.splice(
          rows.findIndex((row) => row.status !== 'active'),
          1,
        );
      rows.push({
        id,
        from,
        to,
        at: h.ctx.now,
        give: p.give,
        request: p.request,
        status: 'pending',
      });
      (h.state.treaties ??= {})[key] = rows;
    } else {
      const row = rows.find((row) => row.id === p.id);
      if (!row || row.status !== (p.op === 'end' ? 'active' : 'pending'))
        return h.reject('E_NO_OFFER');
      if (p.op === 'end') row.status = 'ended';
      else if (p.op === 'withdraw' && row.from === from) row.status = 'withdrawn';
      else if (p.op === 'decline' && row.to === from) row.status = 'declined';
      else if (p.op === 'accept' && row.to === from) {
        terms(h, row.give, row.from, row.from);
        terms(h, row.request, row.to, row.to);
        checkPayment(h, row.give, row.from, row.to);
        checkPayment(h, row.request, row.to, row.from);
        transfer(h, row.give, row.from, row.to);
        transfer(h, row.request, row.to, row.from);
        if (row.give.passage || row.request.passage) {
          const previous = rows.find((r) => r.status === 'active');
          if (previous) previous.status = 'replaced';
          row.status = 'active';
        } else row.status = 'completed';
      } else return h.reject('E_FORBIDDEN');
    }
    h.emit('diplomacy.treaty.changed', { from, to, op: p.op });
  });
  api.onAction('diplomacy.embargo', (action, h) => {
    const parsed = embargoSchema.safeParse(action.payload);
    if (!parsed.success) return h.reject('E_BAD_PAYLOAD');
    const { target, changes } = parsed.data;
    const from = action.playerId;
    seats(h, from, target);
    if (
      changes.some((c) => !isTradable(h.ctx.data, c.resource)) ||
      new Set(changes.map((c) => c.resource)).size !== changes.length
    )
      return h.reject('E_BAD_PAYLOAD');
    const key = offerKey(from, target);
    const all = h.state.resourceEmbargoes ?? {};
    const rules = all[key] ?? {};
    for (const { resource, mode } of changes) {
      if (mode === 'off') delete rules[resource];
      else rules[resource] = mode;
    }
    if (Object.keys(rules).length) all[key] = rules;
    else delete all[key];
    if (Object.keys(all).length) h.state.resourceEmbargoes = all;
    else delete h.state.resourceEmbargoes;
    h.emit('diplomacy.embargo.changed', { from, to: target });
  });
}
