import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '../../localization/runtime';
import {
  createInitialState,
  type Action,
  type GameState,
} from '../../packages/shared-core/src/index';
import { initCoalitionWindow, openCoalitions, syncCoalitions, tickCoalitionTimers } from './coalitionWindow';

function element() {
  const listeners: Array<(event: { target: unknown }) => void> = [];
  const classes = new Set<string>();
  let html = '';
  let htmlWrites = 0;
  const panel = {
    get innerHTML() { return html; },
    set innerHTML(value: string) { html = value; htmlWrites++; },
    get htmlWrites() { return htmlWrites; },
    querySelectorAll: (): Array<{ dataset: Record<string, string | undefined>; textContent: string }> => [...panel.innerHTML.matchAll(/<[^>]*data-coal-timer="([^"]+)" data-coal-deadline="([^"]+)"[^>]*>([^<]*)</g)].map((match) => ({
      dataset: { coalTimer: match[1], coalDeadline: match[2] },
      set textContent(value: string) { panel.innerHTML = panel.innerHTML.replace(match[0], match[0].replace(match[3]!, value)); },
    })),
    classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
    addEventListener: (_type: string, listener: (event: { target: unknown }) => void) =>
      listeners.push(listener),
    click: (selector: string, dataset: Record<string, string> = {}) => {
      const target = { closest: (s: string) => (s === selector ? { dataset } : null) };
      listeners.forEach((listener) => listener({ target }));
    },
  };
  return panel;
}

function world(): GameState {
  const state = createInitialState({ seed: 'coalition-ui', version: { data: '1', manifest: '1' } });
  state.players.p1 = { id: 'p1', name: 'Orion', faction: 'x', status: 'active', resources: {} };
  // Ещё два выбывших места: с двумя игроками на карте это дуэль, а в дуэли коалиций нет.
  for (const id of ['p8', 'p9'])
    state.players[id] = { id, name: id, faction: 'x', status: 'defeated', resources: {} };
  return state;
}

function ownCoalition(state: GameState): GameState {
  return {
    ...state,
    coalitions: {
      c1: { id: 'c1', founder: 'p1', members: ['p1'], emblem: 'star', description: '' },
    },
  };
}

let panel: ReturnType<typeof element>;
let env: { state: GameState; orders: Action[]; accepted: boolean; local: boolean };
beforeEach(() => {
  panel = element();
  const rail = element();
  const elements = new Map([['coalwin', panel], ['rail-coal', rail]]);
  vi.stubGlobal('document', {
    getElementById: (id: string) => elements.get(id) ?? null,
  });
  env = { state: world(), orders: [], accepted: true, local: false };
  initCoalitionWindow({
    state: () => env.state,
    me: () => 'p1',
    names: () => ({ p1: 'Orion', p2: 'Vega' }),
    ownerColor: () => '#fff',
    playerOrder: (action) => {
      env.orders.push(action);
      if (env.accepted && env.local) env.state = ownCoalition(env.state);
      return env.accepted;
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('session coalition creation', () => {
  it('shows an explicit create button before any alliance exists', () => {
    openCoalitions();
    expect(panel.innerHTML).toContain('class="cw-create"');
    expect(panel.innerHTML).toContain(t('coal.create'));
  });

  it('sends intent, waits for the server snapshot, then opens the new card', () => {
    openCoalitions();
    panel.click('.cw-create');
    expect(env.orders).toEqual([
      expect.objectContaining({ type: 'coalition.create', playerId: 'p1', payload: {} }),
    ]);
    expect(env.state.coalitions).toBeUndefined();
    expect(panel.innerHTML).not.toContain('id="cw-text"');
    env.state = ownCoalition(env.state);
    syncCoalitions();
    expect(panel.innerHTML).toContain('id="cw-text"');
    expect(panel.innerHTML).toContain('data-emblem="star"');
    expect(panel.innerHTML).not.toContain('class="cw-create"');
  });

  it('opens the card immediately when a local order has already applied', () => {
    env.local = true;
    openCoalitions();
    panel.click('.cw-create');
    expect(panel.innerHTML).toContain('id="cw-text"');
  });

  it('keeps the list after a refused order', () => {
    env.accepted = false;
    openCoalitions();
    panel.click('.cw-create');
    expect(panel.innerHTML).toContain('class="cw-create"');
    env.state = ownCoalition(env.state);
    syncCoalitions();
    expect(panel.innerHTML).not.toContain('id="cw-text"');
  });

  it.each(['team', 'member'] as const)(
    'does not offer or dispatch creation for %s',
    (reason) => {
      if (reason === 'team') env.state.modeId = 'team_2v2';
      if (reason === 'member') env.state = ownCoalition(env.state);
      openCoalitions();
      expect(panel.innerHTML).not.toContain('class="cw-create"');
      panel.click('.cw-create');
      expect(env.orders).toHaveLength(0);
    },
  );

  it('updates availability when a new snapshot changes the actor status', () => {
    openCoalitions();
    env.state.players.p1!.status = 'defeated';
    syncCoalitions();
    expect(panel.innerHTML).not.toContain('class="cw-create"');
  });
});


describe('coalition invitation, kick and exit UI', () => {
  function openOwnCard(member = false): void {
    env.state = ownCoalition(env.state);
    env.state.players.p2 = { ...env.state.players.p1!, id: 'p2', name: 'Vega' };
    if (member) env.state.coalitions!.c1!.members.push('p2');
    openCoalitions();
    panel.click('[data-coal]', { coal: 'c1' });
  }
  it('only lists players who actually applied to this member', () => {
    openOwnCard();
    expect(panel.innerHTML).not.toContain('Vega');
    panel.click('[data-coal-offer]', { coalOffer: 'p2' });
    expect(env.orders).toEqual([]);
    env.state.diplomacyOffers = { 'p2>p1': 'alliance' };
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.applications'));
    expect(panel.innerHTML).toContain('Vega');
    expect(panel.innerHTML).toContain(t('coal.invite.accept'));
    panel.click('[data-coal-offer]', { coalOffer: 'p2' });
    expect(env.orders[0]).toMatchObject({ type: 'diplomacy.declare', payload: { target: 'p2', stance: 'alliance' } });
  });
  it('lets an outsider apply, wait for a reply or accept an invitation', () => {
    openOwnCard();
    const c = env.state.coalitions!.c1!;
    c.founder = 'p2';
    c.members = ['p2'];
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.apply'));
    const click = () => panel.click('[data-coal-offer]', { coalOffer: 'p2' });
    click();
    expect(env.orders[0]).toMatchObject({ type: 'diplomacy.declare', payload: { target: 'p2', stance: 'alliance' } });
    env.state.diplomacyOffers = { 'p1>p2': 'alliance' };
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.apply.waiting'));
    click();
    expect(env.orders).toHaveLength(1);
    env.state.diplomacyOffers = { 'p2>p1': 'alliance' };
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.invite.join'));
    click();
    expect(env.orders).toHaveLength(2);
  });
  it('shows each departing player by name on reopening the list and the detail card', () => {
    openOwnCard(true);
    env.state.coalitions!.c1!.departures = {
      p1: { at: env.state.time + 86_400_000, kind: 'leave', by: 'p1' },
      p2: { at: env.state.time + 3_600_000, kind: 'kick', by: 'p1' },
    };
    env.state.time += 60_000;
    openCoalitions();
    for (const open of [false, true]) {
      if (open) panel.click('[data-coal]', { coal: 'c1' });
      expect(panel.innerHTML).toContain(`Orion (${t('comms.you')})</b><span data-coal-timer="leave"`);
      expect(panel.innerHTML).toContain('Vega</b><span data-coal-timer="kick"');
      expect(panel.innerHTML).toContain(t('coal.departure.leave', { time: t('fmt.hours', { n: 23 }) + ' ' + t('fmt.minutes', { n: 59 }) }));
    }
    env.state.time += 60_000;
    tickCoalitionTimers();
    expect(panel.innerHTML).toContain(t('coal.departure.kick', { time: t('fmt.minutes', { n: 58 }) }));
  });
  it('asks before kicking and shows the server countdown without another kick button', () => {
    openOwnCard(true);
    panel.click('[data-kick]', { kick: 'p2' });
    expect(env.orders).toEqual([]);
    expect(panel.innerHTML).toContain(t('coal.kick.confirm'));
    panel.click('[data-kick]', { kick: 'p2' });
    expect(env.orders).toEqual([expect.objectContaining({ type: 'coalition.kick', payload: { target: 'p2' } })]);
    env.state.coalitions!.c1!.departures = { p2: { at: env.state.time + 86_400_000, kind: 'kick', by: 'p1' } };
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.departure.kick', { time: t('fmt.hours', { n: 24 }) }));
    expect(panel.innerHTML).not.toContain('data-kick="p2"');
    panel.click('[data-kick]', { kick: 'p2' });
    expect(env.orders).toHaveLength(1);
    env.state.time += 3_600_000;
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.departure.kick', { time: t('fmt.hours', { n: 23 }) }));
  });
  it('keeps the member card while leaving and then shows the remaining cooldown', () => {
    openOwnCard();
    panel.click('.cw-leave');
    expect(env.orders).toHaveLength(0);
    panel.click('.cw-leave');
    expect(env.orders[0]).toMatchObject({ type: 'coalition.leave', payload: {} });
    env.state.coalitions!.c1!.departures = { p1: { at: env.state.time + 86_400_000, kind: 'leave', by: 'p1' } };
    syncCoalitions();
    expect(panel.innerHTML).not.toContain('class="cw-leave');
    expect(panel.innerHTML).toContain(t('coal.departure.leave', { time: t('fmt.hours', { n: 24 }) }));
    env.state.coalitions = {};
    env.state.coalitionJoinAfter = { p1: env.state.time + 172_800_000 };
    syncCoalitions();
    expect(panel.innerHTML).not.toContain('class="cw-create"');
    expect(panel.innerHTML).toContain(t('coal.cooldown', { time: t('fmt.hours', { n: 48 }) }));
  });
  it('shows real departure hours at ×24 and preserves the deadline after a ×2 restart', () => {
    const hour = 3_600_000;
    const wall = 1_800_000_000_000;
    env.state.coalitionClock = { wallTime: wall, gameTime: env.state.time, timeScale: 24 };
    openOwnCard(true);
    env.state.coalitions!.c1!.departures = { p2: {
      at: env.state.time + 24 * hour * 24, wallAt: wall + 24 * hour, kind: 'kick', by: 'p1',
    } };
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.departure.kick', { time: t('fmt.hours', { n: 24 }) }));
    env.state.time += 24 * hour; // One real hour, not one day.
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.departure.kick', { time: t('fmt.hours', { n: 23 }) }));
    env.state = JSON.parse(JSON.stringify(env.state)) as GameState;
    env.state.coalitionClock = { wallTime: wall + hour, gameTime: env.state.time, timeScale: 2 };
    env.state.coalitions!.c1!.departures!.p2!.at = env.state.time + 23 * hour * 2;
    const writesBeforeRebase = panel.htmlWrites;
    syncCoalitions();
    expect(panel.htmlWrites).toBe(writesBeforeRebase); // Keep the focused editor during a clock rebase.
    env.state.time += 2 * hour;
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.departure.kick', { time: t('fmt.hours', { n: 22 }) }));
  });
  it('maps a legacy game deadline through the server anchor and shows real cooldown hours', () => {
    const hour = 3_600_000;
    const wall = 1_800_000_000_000;
    env.state.coalitionClock = { wallTime: wall, gameTime: env.state.time, timeScale: 24 };
    openOwnCard();
    env.state.coalitions!.c1!.departures = { p1: {
      at: env.state.time + 24 * hour * 24, kind: 'leave', by: 'p1',
    } };
    syncCoalitions();
    expect(panel.innerHTML).toContain(t('coal.departure.leave', { time: t('fmt.hours', { n: 24 }) }));
    env.state.coalitions = {};
    env.state.coalitionJoinAfter = { p1: wall + 48 * hour };
    env.state.time += 48 * hour; // Two real hours.
    syncCoalitions();
    expect(panel.innerHTML).not.toContain('class="cw-create"');
    expect(panel.innerHTML).toContain(t('coal.cooldown', { time: t('fmt.hours', { n: 46 }) }));
  });
  it('allows a membership application after the recipient cooldown expires', () => {
    const hour = 3_600_000;
    const wall = 1_800_000_000_000;
    env.state.coalitionClock = { wallTime: wall, gameTime: env.state.time, timeScale: 24 };
    env.state.coalitionJoinAfter = { p2: wall + 48 * hour };
    openOwnCard();
    env.state.coalitions!.c1!.founder = 'p2';
    env.state.coalitions!.c1!.members = ['p2'];
    syncCoalitions();
    const button = (): string => panel.innerHTML.match(/<button[^>]*data-coal-offer="p2"[^>]*>/)![0];
    expect(button()).toContain('disabled');
    env.state.time += 48 * hour * 24;
    syncCoalitions();
    expect(button()).not.toContain('disabled');
    panel.click('[data-coal-offer]', { coalOffer: 'p2' });
    expect(env.orders[0]).toMatchObject({ type: 'diplomacy.declare', payload: { target: 'p2', stance: 'alliance' } });
  });
  it('hides kick controls from ordinary members and guards synthetic clicks', () => {
    openOwnCard(true);
    env.state.coalitions!.c1!.founder = 'p2';
    syncCoalitions();
    expect(panel.innerHTML).not.toContain('data-kick=');
    panel.click('[data-kick]', { kick: 'p2' });
    panel.click('[data-kick]', { kick: 'p2' });
    expect(env.orders).toHaveLength(0);
  });
});

describe('team mode: the team is the coalition (owner 2026-11-21)', () => {
  function teamWorld(): void {
    env.state = ownCoalition(env.state);
    env.state.modeId = 'team_2v2';
    env.state.players.p2 = { ...env.state.players.p1!, id: 'p2', name: 'Vega' };
    env.state.players.p3 = { ...env.state.players.p1!, id: 'p3', name: 'Lyra' };
    env.state.coalitions!.c1!.members = ['p1', 'p2'];
    env.state.coalitions!.c2 = { id: 'c2', founder: 'p3', members: ['p3'], emblem: 'sun', description: '' };
  }
  it('lists both sides with their roster as the seat count, without creation', () => {
    teamWorld();
    openCoalitions();
    expect(panel.innerHTML).toContain(t('coal.team'));
    expect(panel.innerHTML).toContain('☻ 2 / 2');
    expect(panel.innerHTML).toContain('☻ 1 / 1');
    expect(panel.innerHTML).not.toContain('class="cw-create"');
    expect(panel.innerHTML).not.toContain(t('coal.capacity', { n: 2 }));
  });
  it('lets the team edit its card but offers no exit, kick or invitations', () => {
    teamWorld();
    openCoalitions();
    panel.click('[data-coal]', { coal: 'c1' });
    expect(panel.innerHTML).toContain('id="cw-text"');
    expect(panel.innerHTML).not.toContain('cw-leave');
    expect(panel.innerHTML).not.toContain('data-kick');
    expect(panel.innerHTML).not.toContain('data-coal-offer');
    expect(panel.innerHTML).not.toContain('cw-mem empty');
  });
  it('keeps the old hint for a team match started before teams were coalitions', () => {
    env.state.modeId = 'team_2v2';
    openCoalitions();
    expect(panel.innerHTML).toContain(t('coal.fixed'));
  });
});
