// TEC-11 (docs/time-economy-roadmap.md): the economy of time from the match journal —
// how many hours each player shortened with Sovereigns ◆, with cards and for free, how
// many ◆ that cost, and the player's actual K: 1 + budget hours used / game hours the
// match ran. The owner's ceiling is K = 1.5; payers far below it mean the price is too
// high, everyone at it means the budget, not the price, decides.
//
// Reads the journal's `events` rows (`queue.sped`, `resources.bought` — the core's own
// receipts of a speed-up, a resource purchase and a card) and the hourly `economy` rows
// for the match's game time. Pure: no I/O.

const HOUR = 3_600_000;

/** Per match: game hours it ran and, per player, the time-economy totals. */
export function timeEconomy(rows) {
  const matches = new Map();
  const matchOf = (id) => {
    let m = matches.get(id);
    if (!m) {
      m = { match: id, from: Infinity, to: -Infinity, players: new Map() };
      matches.set(id, m);
    }
    return m;
  };
  const playerOf = (m, id) => {
    let p = m.players.get(id);
    if (!p) {
      p = { player: id, paidHours: 0, cardHours: 0, freeFinishes: 0, resourceHours: 0, sovereigns: 0, cards: 0 };
      m.players.set(id, p);
    }
    return p;
  };
  for (const row of rows) {
    if (typeof row?.match !== 'string') continue;
    if (row.kind === 'economy' && Number.isFinite(row.atTime)) {
      const m = matchOf(row.match);
      m.from = Math.min(m.from, row.atTime);
      m.to = Math.max(m.to, row.atTime);
      continue;
    }
    if (row.kind !== 'events' || !Array.isArray(row.events)) continue;
    for (const e of row.events) {
      const p = e?.payload;
      if ((e?.type !== 'queue.sped' && e?.type !== 'resources.bought') || typeof p?.playerId !== 'string') continue;
      const hours = Number.isFinite(p.hours) && p.hours > 0 ? p.hours : 0;
      const s = playerOf(matchOf(row.match), p.playerId);
      if (p.free) {
        s.freeFinishes += 1;
        continue;
      }
      if (p.card) {
        s.cards += 1;
        s.cardHours += hours;
      } else s.paidHours += hours;
      if (e.type === 'resources.bought') s.resourceHours += hours;
      if (Number.isFinite(p.sovereigns) && p.sovereigns > 0) s.sovereigns += p.sovereigns;
    }
  }
  return [...matches.values()]
    .filter((m) => m.players.size > 0)
    .map((m) => {
      const elapsedHours = m.to > m.from ? (m.to - m.from) / HOUR : null;
      return {
        match: m.match,
        elapsedHours,
        players: [...m.players.values()]
          .map((p) => ({
            ...p,
            k: elapsedHours ? 1 + (p.paidHours + p.cardHours) / elapsedHours : null,
          }))
          .sort((a, b) => b.sovereigns - a.sovereigns || a.player.localeCompare(b.player)),
      };
    })
    .sort((a, b) => a.match.localeCompare(b.match));
}

/** The report lines (Russian, as the rest of `pnpm run analytics`). */
export function timeEconomyLines(rows) {
  const matches = timeEconomy(rows);
  const out = ['', 'Экономика времени (TEC-11; K — 1 + ускоренные часы / часы партии, потолок 1,5):'];
  if (!matches.length) return [...out, '  Ускорений и покупок за ◆ не было.'];
  const r1 = (x) => (x === null ? '—' : x.toFixed(2));
  for (const m of matches) {
    out.push(`  ${m.match} · партия ${m.elapsedHours === null ? '—' : `${Math.round(m.elapsedHours)} ч`}`);
    for (const p of m.players)
      out.push(
        `    ${p.player}: K ${r1(p.k)} · за ◆ ${r1(p.paidHours)} ч (${p.sovereigns} ◆), карточками ${r1(p.cardHours)} ч (${p.cards}), ресурсы ${r1(p.resourceHours)} ч, даром ${p.freeFinishes}`,
      );
  }
  return out;
}
