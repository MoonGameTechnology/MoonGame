import { describe, expect, it } from 'vitest';
import { parseGraduationOffer } from './graduationReward';

describe('act X reward offer (ONB-28)', () => {
  it('reads the offer the server sends', () => {
    const graduation = {
      modules: ['targeting_array', 'shield_booster'],
      scientists: [{ id: 'bastion_marshal', shards: 100 }],
    };
    expect(parseGraduationOffer({ graduation })).toEqual(graduation);
  });

  it('nothing to choose or a malformed field shows no dialog', () => {
    expect(parseGraduationOffer({})).toBeNull();
    expect(parseGraduationOffer(null)).toBeNull();
    expect(parseGraduationOffer({ graduation: { modules: 'x', scientists: [] } })).toBeNull();
    expect(
      parseGraduationOffer({ graduation: { modules: ['a'], scientists: [{ id: 'b', shards: 0 }] } }),
    ).toBeNull();
  });
});
