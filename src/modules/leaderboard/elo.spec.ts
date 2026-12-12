import { applyElo, eloDelta, expectedScore } from './elo.js';

describe('elo', () => {
  it('equal ratings expect 0.5', () => {
    expect(expectedScore(1000, 1000)).toBeCloseTo(0.5);
  });

  it('win between equals moves k/2', () => {
    expect(eloDelta(1000, 1000, 1, 32)).toBe(16);
    expect(applyElo(1000, 1000, 1, 32)).toEqual([1016, 984]);
  });

  it('draw between equals changes nothing', () => {
    expect(applyElo(1200, 1200, 0.5)).toEqual([1200, 1200]);
  });

  it('upset win gains more than expected win', () => {
    const upset = eloDelta(1000, 1400, 1);
    const expected = eloDelta(1400, 1000, 1);
    expect(upset).toBeGreaterThan(expected);
    expect(upset).toBe(29);
  });

  it('is zero-sum and floors at 100', () => {
    const [a, b] = applyElo(1100, 1300, 0);
    expect(a + b).toBe(2400);
    expect(applyElo(100, 2000, 0)[0]).toBe(100);
  });
});
