import { describe, it, expect } from 'vitest';


import { shippedGameData } from '../../../data/bundle';
import { skirmishState } from './gameData';

const data = shippedGameData();

describe('skirmishState — the single-player door', () => {
  it('builds a state from the shipped skirmish map', () => {
    expect(Object.keys(skirmishState(data).planets)).toHaveLength(5);
  });
});
