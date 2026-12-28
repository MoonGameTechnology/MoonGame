import { expect, it } from 'vitest';
import { createInitialState, createKernel, parseGameData, visibleView, type GameState } from '@void/shared-core';
import { MatchRoom } from './matchRoom';
import type { ServerMessage } from './protocol';
import { currentProjection, type RulesetProjection } from './rulesets/projection';

it('keeps full-map numbers on a pinned exploration welcome without exposing hidden worlds', () => {
  const state = createInitialState({ seed: 'names', version: { data: 'test', manifest: 'test' } });
  state.match.darkFog = true;
  state.sight = { world: 0, fleet: 20, radarScale: 1 };
  // C0R2 wins the first choice STYX-3, even while invisible to p1.
  for (const [id, owner, x] of [['C2R4', 'p1', 0], ['C0R2', 'p2', 2000]] as const) {
    state.players[owner] = { id: owner, name: owner, faction: owner, status: 'active', resources: {} };
    state.planets[id] = { id, owner, position: { x, y: 0 }, links: [], traits: [], resources: {},
      buildings: [], garrison: [] };
  }
  const legacy: RulesetProjection = { ...currentProjection, visibleView(s, who, data) {
    const projection = visibleView(s, who, data);
    for (const p of Object.values(projection.view.planets)) delete p.chartNumber;
    return projection;
  } };
  function login(initialState: GameState, projection: RulesetProjection) {
    const host = new MatchRoom({ id: 'legacy', kernel: createKernel([]), initialState,
      data: parseGameData({ version: 'test', resources: ['credits'], units: {}, factions: {},
        buildings: {}, events: {}, sectors: {}, planetTypes: {} }), projection, now: () => 0 });
    const messages: ServerMessage[] = [];
    host.addPeer('p1', { send(raw) { messages.push(JSON.parse(raw) as ServerMessage); } });
    const first = messages[0]!;
    if (first.type !== 'welcome') throw new Error('Expected welcome');
    expect(host.state.planets.C2R4).not.toHaveProperty('chartNumber');
    return first.state.planets;
  }
  const start = login(structuredClone(state), legacy);
  expect(Object.keys(start)).toEqual(['C2R4']);
  expect(start.C2R4!.chartNumber).toBe(4);
  expect(login(structuredClone(state), currentProjection)).toEqual(start);
  state.surveyed = { p1: { C0R2: { visited: true, at: 1 } } };
  const later = login(structuredClone(state), legacy);
  expect(later.C0R2!.chartNumber).toBe(3);
  expect(later.C2R4!.chartNumber).toBe(4);
});
