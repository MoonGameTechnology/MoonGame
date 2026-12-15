import { expect, it } from 'vitest';
import { terminalCasualties, type GameState } from '@void/shared-core';
import { eventVisibleTo, redactEvent } from './eventFog';

const ships = { f: { id: 'f', owner: 'red' } } as unknown as GameState['fleets'];
const killed = {
  type: 'unit.died',
  payload: { fleetId: 'f', owner: 'red', at: 'p', count: 1, lossCost: { metal: 5 } },
};
const destroyed = { type: 'fleet.destroyed', payload: { fleetId: 'f', owner: 'red' } };

it('only marks the final visible loss of an identified fleet, keeping the private event private', () => {
  const first = { ...killed };
  const last = terminalCasualties([first, killed, destroyed]);
  expect(last.has(killed)).toBe(true);
  expect(last.has(first)).toBe(false);
  const nodes = new Set(['p']);
  expect(eventVisibleTo(destroyed, 'blue', nodes, new Set(), {})).toBe(false);
  expect(eventVisibleTo(killed, 'blue', new Set(), new Set(), {})).toBe(false);
  expect(eventVisibleTo(killed, 'blue', nodes, new Set(), {})).toBe(true);
  expect(redactEvent(killed, nodes, 'blue', ships).payload).toEqual({
    fleetId: 'f',
    owner: 'red',
    at: 'p',
    count: 1,
    fleetLost: true,
  });
  for (const prior of [{}, undefined, { f: { owner: 'green' } } as unknown as GameState['fleets']])
    expect(redactEvent(killed, nodes, 'blue', prior).payload).not.toHaveProperty('fleetLost');
  expect(killed.payload).not.toHaveProperty('fleetLost');
});

it('never promotes a partial loss, spent munition, merger, or an earlier visible casualty', () => {
  const later = { ...killed, payload: { ...killed.payload, at: 'hidden' } };
  for (const events of [
    [killed],
    [killed, { ...destroyed, type: 'fleet.merged' }],
    [killed, { ...destroyed, payload: { ...destroyed.payload, spent: true } }],
    [killed, later, destroyed],
    [destroyed, killed],
  ]) {
    expect(terminalCasualties(events).has(killed)).toBe(false);
  }
});
