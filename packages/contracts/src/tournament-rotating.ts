/**
 * Rotating-partner rounds (`TRN-3`; TASK-248, PRD §12 q1399).
 *
 * The social doubles night of pickleball and tennis clubs ("round robin with
 * rotating partners", the king-of-the-court mixer): **individuals** register,
 * every round each court gets two teams of two drawn so that partners and
 * opponents change, and standings are **individual**. Distinct from Swiss
 * (q1396) and from Americano/Mexicano scoring, which nothing here models.
 *
 * Each round is generated from the rounds before it:
 * 1. **Who sits out.** Four players a court; when the courts or the count
 *    leave players over, the ones who have sat out least sit out (ties by a
 *    rotation of the registration order), so sit-outs never differ by more
 *    than one between any two players.
 * 2. **Partners** are paired with the fewest repeated partnerships any pairing
 *    of the round could have (`pairFewestRepeats`, exact), preferring the
 *    registration order otherwise.
 * 3. **Opponents**: the teams are paired into games with the fewest games in
 *    which anybody faces somebody they faced before — counted per game, not
 *    per pair of players, which keeps it one exact matching.
 *
 * **Engine only in TASK-248**: a match row holds two entries, and a game here
 * holds four people, so storing and scoring these rounds is TASK-248a.
 */

import { pairFewestRepeats, pairKey } from './tournament-matching.js';

export interface RotatingGame {
  readonly teamA: readonly [string, string];
  readonly teamB: readonly [string, string];
}

export interface RotatingRound {
  readonly games: readonly RotatingGame[];
  readonly sitOut: readonly string[];
  /** Partnerships that repeat an earlier round's: the fewest any pairing of this round has. */
  readonly repeatedPartners: number;
}

export interface RotatingHistory {
  readonly rounds: readonly RotatingRound[];
}

/** A team's key (`a NUL b`) back to its two players. */
function membersOf(team: string): [string, string] {
  const [a = '', b = ''] = team.split('\u0000');
  return [a, b];
}

function inOrder(players: readonly string[], ids: readonly string[]): string[] {
  const wanted = new Set(ids);
  return players.filter((id) => wanted.has(id));
}

/**
 * The next round for `players` (registration order) on at most `courts`
 * courts (`null`: as many as four-somes fit).
 */
export function rotatingPartnerRound(
  players: readonly string[],
  history: RotatingHistory,
  courts: number | null = null,
): RotatingRound {
  const fit = Math.floor(players.length / 4);
  const games = courts === null ? fit : Math.min(fit, courts);
  if (games < 1) throw new RangeError('a rotating-partner round needs four players and a court');
  const round = history.rounds.length;
  const sat = new Map<string, number>(players.map((id) => [id, 0]));
  const partnered = new Set<string>();
  const faced = new Set<string>();
  for (const past of history.rounds) {
    for (const id of past.sitOut) sat.set(id, (sat.get(id) ?? 0) + 1);
    for (const game of past.games) {
      partnered.add(pairKey(...game.teamA));
      partnered.add(pairKey(...game.teamB));
      for (const a of game.teamA) for (const b of game.teamB) faced.add(pairKey(a, b));
    }
  }
  const out = players.length - games * 4;
  // Ties go to the end of the registration order, moved on by `out` places each round.
  const rotation = (index: number): number => (index + round * out) % players.length;
  const sitOut = players
    .map((id, index) => ({ id, index }))
    .toSorted(
      (x, y) =>
        (sat.get(x.id) ?? 0) - (sat.get(y.id) ?? 0) || rotation(y.index) - rotation(x.index),
    )
    .slice(0, out)
    .map((row) => row.id);
  const playing = players.filter((id) => !sitOut.includes(id));

  const partners = pairFewestRepeats(
    playing,
    (a, b) => partnered.has(pairKey(a, b)),
    (_first, rest) => rest,
  );
  const teams = partners.pairs.map(([a, b]) => `${a}\u0000${b}`);
  const opposed = pairFewestRepeats(
    teams,
    (x, y) => membersOf(x).some((a) => membersOf(y).some((b) => faced.has(pairKey(a, b)))),
    (_first, rest) => rest,
  );
  return {
    games: opposed.pairs.map(([x, y]) => ({ teamA: membersOf(x), teamB: membersOf(y) })),
    sitOut: inOrder(players, sitOut),
    repeatedPartners: partners.repeats,
  };
}

/** `rounds` rounds in a row, each generated from the ones before it. */
export function rotatingPartnerSchedule(
  players: readonly string[],
  rounds: number,
  courts: number | null = null,
): RotatingRound[] {
  const schedule: RotatingRound[] = [];
  for (let index = 0; index < rounds; index += 1) {
    schedule.push(rotatingPartnerRound(players, { rounds: schedule }, courts));
  }
  return schedule;
}

/** One scored game of a rotating-partner round. */
export interface RotatingResult {
  readonly game: RotatingGame;
  readonly pointsA: number;
  readonly pointsB: number;
}

export interface RotatingStanding {
  readonly id: string;
  readonly rank: number;
  readonly played: number;
  readonly won: number;
  readonly pointDifference: number;
}

/**
 * Individual standings: games won, then point difference, then registration
 * order. A tied game (equal points) is a game played and won by nobody.
 */
export function rotatingStandings(
  players: readonly string[],
  results: readonly RotatingResult[],
): RotatingStanding[] {
  const rows = new Map(
    players.map((id, index) => [id, { id, index, played: 0, won: 0, pointDifference: 0 }]),
  );
  for (const result of results) {
    const sides = [
      { team: result.game.teamA, own: result.pointsA, other: result.pointsB },
      { team: result.game.teamB, own: result.pointsB, other: result.pointsA },
    ];
    for (const side of sides) {
      for (const id of side.team) {
        const row = rows.get(id);
        if (row === undefined) continue;
        row.played += 1;
        if (side.own > side.other) row.won += 1;
        row.pointDifference += side.own - side.other;
      }
    }
  }
  return [...rows.values()]
    .toSorted((x, y) => y.won - x.won || y.pointDifference - x.pointDifference || x.index - y.index)
    .map((row, index) => ({
      id: row.id,
      rank: index + 1,
      played: row.played,
      won: row.won,
      pointDifference: row.pointDifference,
    }));
}
