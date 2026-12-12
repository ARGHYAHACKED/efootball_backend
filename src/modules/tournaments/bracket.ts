/**
 * Pure bracket/fixture generation. Entrants are passed already sorted by seed
 * (index 0 = top seed). Ids are opaque strings.
 */

export function nextPowerOfTwo(n: number): number {
  let p = 1;
  while (p < n) p *= 2;
  return p;
}

/**
 * Standard seeding order for a bracket of `size` (power of two): returns seed
 * numbers (1-based) in bracket-slot order, e.g. size 8 -> [1,8,4,5,2,7,3,6],
 * so seeds 1 and 2 can only meet in the final.
 */
export function seedSlots(size: number): number[] {
  let slots = [1, 2];
  while (slots.length < size) {
    const n = slots.length * 2 + 1;
    slots = slots.flatMap((s) => [s, n - s]);
  }
  return slots;
}

export interface KnockoutSlot {
  round: number; // 1-based
  position: number; // 0-based within round
  sideA: string | null;
  sideB: string | null;
  isBye: boolean;
  /** Position of the next-round match the winner feeds, and which slot. */
  nextPosition: number | null;
  nextSlot: 0 | 1 | null;
}

/**
 * Single elimination with byes. With n entrants, the bracket has size P = 2^k >= n
 * and P - n byes, which fall to the top seeds (their first-round slot opponent is empty).
 */
export function generateKnockout(entrants: string[]): { rounds: number; slots: KnockoutSlot[] } {
  if (entrants.length < 2) throw new Error('At least 2 entrants are required');
  const size = nextPowerOfTwo(entrants.length);
  const rounds = Math.log2(size);
  const order = seedSlots(size);
  const slots: KnockoutSlot[] = [];

  for (let r = 1; r <= rounds; r++) {
    const matchesInRound = size / 2 ** r;
    for (let pos = 0; pos < matchesInRound; pos++) {
      const isFinal = r === rounds;
      let sideA: string | null = null;
      let sideB: string | null = null;
      let isBye = false;
      if (r === 1) {
        sideA = entrants[order[pos * 2] - 1] ?? null;
        sideB = entrants[order[pos * 2 + 1] - 1] ?? null;
        isBye = !sideA || !sideB;
      }
      slots.push({
        round: r,
        position: pos,
        sideA,
        sideB,
        isBye,
        nextPosition: isFinal ? null : Math.floor(pos / 2),
        nextSlot: isFinal ? null : ((pos % 2) as 0 | 1),
      });
    }
  }
  return { rounds, slots };
}

export function knockoutRoundName(round: number, totalRounds: number): string {
  const fromEnd = totalRounds - round;
  if (fromEnd === 0) return 'Final';
  if (fromEnd === 1) return 'Semi-finals';
  if (fromEnd === 2) return 'Quarter-finals';
  return `Round of ${2 ** (fromEnd + 1)}`;
}

/** Round-robin fixtures via the circle method. Each round is a list of [home, away] pairs. */
export function roundRobin(entrants: string[]): [string, string][][] {
  if (entrants.length < 2) throw new Error('At least 2 entrants are required');
  const list: (string | null)[] = [...entrants];
  if (list.length % 2 === 1) list.push(null); // bye
  const n = list.length;
  const rounds: [string, string][][] = [];
  for (let r = 0; r < n - 1; r++) {
    const pairs: [string, string][] = [];
    for (let i = 0; i < n / 2; i++) {
      const a = list[i];
      const b = list[n - 1 - i];
      if (a && b) pairs.push(r % 2 === 0 ? [a, b] : [b, a]);
    }
    rounds.push(pairs);
    // rotate all but the first element
    list.splice(1, 0, list.pop()!);
  }
  return rounds;
}

/** Snake-draft entrants into groups so seeds are spread evenly. */
export function distributeGroups(entrants: string[], groupSize: number): string[][] {
  const groupCount = Math.max(2, Math.ceil(entrants.length / groupSize));
  const groups: string[][] = Array.from({ length: groupCount }, () => []);
  entrants.forEach((e, i) => {
    const row = Math.floor(i / groupCount);
    const col = i % groupCount;
    groups[row % 2 === 0 ? col : groupCount - 1 - col].push(e);
  });
  return groups;
}

export const groupLabel = (i: number) => String.fromCharCode(65 + i);

export interface StandingRow {
  id: string;
  played: number;
  wins: number;
  draws: number;
  losses: number;
  goalsFor: number;
  goalsAgainst: number;
  goalDiff: number;
  points: number;
}

/** League table: 3 points win, 1 draw. Tiebreak: points, goal difference, goals for, head-to-head wins, id. */
export function computeStandings(entrants: string[], results: { a: string; b: string; scoreA: number; scoreB: number }[]): StandingRow[] {
  const rows = new Map<string, StandingRow>(
    entrants.map((id) => [id, { id, played: 0, wins: 0, draws: 0, losses: 0, goalsFor: 0, goalsAgainst: 0, goalDiff: 0, points: 0 }]),
  );
  const h2h = new Map<string, number>();
  for (const r of results) {
    const A = rows.get(r.a);
    const B = rows.get(r.b);
    if (!A || !B) continue;
    A.played++; B.played++;
    A.goalsFor += r.scoreA; A.goalsAgainst += r.scoreB;
    B.goalsFor += r.scoreB; B.goalsAgainst += r.scoreA;
    if (r.scoreA > r.scoreB) { A.wins++; B.losses++; A.points += 3; h2h.set(`${r.a}>${r.b}`, (h2h.get(`${r.a}>${r.b}`) ?? 0) + 1); }
    else if (r.scoreA < r.scoreB) { B.wins++; A.losses++; B.points += 3; h2h.set(`${r.b}>${r.a}`, (h2h.get(`${r.b}>${r.a}`) ?? 0) + 1); }
    else { A.draws++; B.draws++; A.points++; B.points++; }
  }
  const list = [...rows.values()].map((r) => ({ ...r, goalDiff: r.goalsFor - r.goalsAgainst }));
  return list.sort((x, y) =>
    y.points - x.points ||
    y.goalDiff - x.goalDiff ||
    y.goalsFor - x.goalsFor ||
    (h2h.get(`${y.id}>${x.id}`) ?? 0) - (h2h.get(`${x.id}>${y.id}`) ?? 0) ||
    x.id.localeCompare(y.id),
  );
}
