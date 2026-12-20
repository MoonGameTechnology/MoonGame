import { describe, it, expect } from 'vitest';
import { shippedGameData } from '../../../data/bundle';
import { skirmishState } from './skirmish.fixture';

const data = shippedGameData();

describe('skirmishState fixture', () => {
  it('builds a state from the shipped skirmish map', () => {
    expect(Object.keys(skirmishState(data).planets)).toHaveLength(5);
  });
});
