import { describe, expect, it } from 'vitest';
import { GALACTIC_LESSONS, readQualifications } from './galacticLessons';

describe('Galactic War qualifications', () => {
  it('retains only distinct known qualifications', () => {
    expect(readQualifications('["air","other","air"]')).toEqual(['sortie', 'missile']);
    expect(readQualifications(null)).toEqual([]);
    expect(readQualifications('{')).toEqual([]);
    expect(readQualifications('{}')).toEqual([]);
    expect(readQualifications(JSON.stringify([...GALACTIC_LESSONS].reverse()))).toEqual(
      GALACTIC_LESSONS,
    );
  });
});
