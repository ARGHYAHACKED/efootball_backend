import { computeStandings, distributeGroups, generateKnockout, knockoutRoundName, nextPowerOfTwo, roundRobin, seedSlots } from './bracket.js';

const ids = (n: number) => Array.from({ length: n }, (_, i) => `p${i + 1}`);

describe('bracket', () => {
  it('nextPowerOfTwo', () => {
    expect([2, 3, 5, 8, 9].map(nextPowerOfTwo)).toEqual([2, 4, 8, 8, 16]);
  });

  it('seedSlots keeps top seeds apart', () => {
    expect(seedSlots(8)).toEqual([1, 8, 4, 5, 2, 7, 3, 6]);
    expect(seedSlots(4)).toEqual([1, 4, 2, 3]);
  });

  it('knockout with 8 entrants has no byes and 7 matches', () => {
    const { rounds, slots } = generateKnockout(ids(8));
    expect(rounds).toBe(3);
    expect(slots).toHaveLength(7);
    expect(slots.filter((s) => s.isBye)).toHaveLength(0);
    expect(slots[0]).toMatchObject({ sideA: 'p1', sideB: 'p8', nextPosition: 0, nextSlot: 0 });
    expect(slots.at(-1)).toMatchObject({ round: 3, nextPosition: null });
  });

  it('knockout with 6 entrants gives byes to top 2 seeds', () => {
    const { rounds, slots } = generateKnockout(ids(6));
    expect(rounds).toBe(3);
    const r1 = slots.filter((s) => s.round === 1);
    const byes = r1.filter((s) => s.isBye);
    expect(byes).toHaveLength(2);
    expect(byes.map((b) => b.sideA ?? b.sideB).sort()).toEqual(['p1', 'p2']);
    // every entrant appears exactly once in round 1
    const placed = r1.flatMap((s) => [s.sideA, s.sideB]).filter(Boolean);
    expect(new Set(placed).size).toBe(6);
  });

  it('knockout with 5 and 2 entrants', () => {
    expect(generateKnockout(ids(5)).slots.filter((s) => s.round === 1 && s.isBye)).toHaveLength(3);
    const two = generateKnockout(ids(2));
    expect(two.slots).toHaveLength(1);
    expect(two.slots[0]).toMatchObject({ sideA: 'p1', sideB: 'p2', isBye: false });
    expect(() => generateKnockout(ids(1))).toThrow();
  });

  it('round names', () => {
    expect(knockoutRoundName(3, 3)).toBe('Final');
    expect(knockoutRoundName(2, 3)).toBe('Semi-finals');
    expect(knockoutRoundName(1, 4)).toBe('Round of 16');
  });

  it('round robin: everyone plays everyone once', () => {
    for (const n of [4, 5, 6]) {
      const rounds = roundRobin(ids(n));
      const pairs = rounds.flat().map(([a, b]) => [a, b].sort().join('-'));
      expect(new Set(pairs).size).toBe((n * (n - 1)) / 2);
      expect(pairs).toHaveLength((n * (n - 1)) / 2);
      rounds.forEach((r) => {
        const players = r.flat();
        expect(new Set(players).size).toBe(players.length); // nobody plays twice in a round
      });
    }
  });

  it('groups snake-distribute seeds', () => {
    const groups = distributeGroups(ids(8), 4);
    expect(groups).toEqual([['p1', 'p4', 'p5', 'p8'], ['p2', 'p3', 'p6', 'p7']]);
  });

  it('standings sort by points then goal difference', () => {
    const table = computeStandings(['a', 'b', 'c'], [
      { a: 'a', b: 'b', scoreA: 2, scoreB: 0 },
      { a: 'b', b: 'c', scoreA: 1, scoreB: 1 },
      { a: 'c', b: 'a', scoreA: 3, scoreB: 0 },
    ]);
    expect(table.map((r) => r.id)).toEqual(['c', 'a', 'b']);
    expect(table[0]).toMatchObject({ points: 4, goalDiff: 3, played: 2 });
  });
});
