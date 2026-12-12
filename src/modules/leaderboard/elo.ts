/**
 * Standard ELO. `score` is 1 for a win, 0.5 draw, 0 loss from A's perspective.
 * For 2v2, pass each team's average rating; every team member receives the team delta.
 */
export function expectedScore(ratingA: number, ratingB: number): number {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

export function eloDelta(ratingA: number, ratingB: number, score: 0 | 0.5 | 1, k = 32): number {
  return Math.round(k * (score - expectedScore(ratingA, ratingB)));
}

/** Returns [newA, newB]. Ratings never drop below 100. */
export function applyElo(ratingA: number, ratingB: number, score: 0 | 0.5 | 1, k = 32): [number, number] {
  const d = eloDelta(ratingA, ratingB, score, k);
  return [Math.max(100, ratingA + d), Math.max(100, ratingB - d)];
}
