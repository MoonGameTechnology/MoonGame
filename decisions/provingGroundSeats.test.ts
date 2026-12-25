import { expect, it } from 'vitest';
import { provingGroundSeats } from './provingGroundSeats';

it('assigns weak AI only to opponents and explicitly autonomous NPCs on the proving ground', () => {
  const players = {
    me: { id: 'me' },
    rival: { id: 'rival' },
    neutral: { id: 'neutral', npc: true },
    passive: { id: 'passive', npc: true, ai: false },
    swarm: { id: 'swarm', npc: true, ai: true },
  };
  const state = { players } as unknown as Parameters<typeof provingGroundSeats>[0];
  expect([...provingGroundSeats(state, 'me')]).toEqual([['rival', 'weak'], ['swarm', 'weak']]);
});
