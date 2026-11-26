/**
 * R2 draw engines (`TRN-3`, `TRN-10`; TASK-245, PRD §12 q1374, q1375): the USTA
 * draw sheet (seed lines and bye lines) and double elimination with a
 * configurable grand final.
 *
 * Pure functions over draw numbers (1 = top seed), like `tournament-draws.ts`:
 * the API stores what they return. TASK-245a wires both: a division's
 * `seeding: usta` draws its bracket with `ustaDrawSheet`, and the
 * `double_elimination` format stores `doubleEliminationBracket`'s matches with
 * their bracket, which `planSeats` resolves across.
 *
 * **USTA sheet** (Friend at Court 2025, Reg. II.A–II.B; research notes
 * `racquet_sports.md`; the 2026 text was not obtained):
 *
 * 1. Seeds are a power of two, at most one per three entrants (any draw may
 *    have two), never more than 16 (`ustaMaxSeeds`).
 * 2. Seed 1 is on the top line and seed 2 on the bottom line. Each later group
 *    (3–4, 5–8, 9–16) is drawn **by lot** onto the free sections of the next
 *    size — quarters, eighths, sixteenths — on the section's **top line in the
 *    top half and its bottom line in the bottom half** (a 32 draw: 3/4 on 9 and
 *    24, 5–8 on 5, 13, 20, 28; a 64 draw: 9–16 on 5, 13, 21, 29, 36, 44, 52, 60).
 * 3. Byes fill the sheet to a power of two and go to the seeds in order; any
 *    left over go opposite the lines further seeds would hold, spread by halves
 *    and quarters. So a bye is always on an **even line in the top half and an
 *    odd line in the bottom half**, and no bye faces a bye.
 * 4. The unseeded entrants are drawn by lot onto the lines left.
 *
 * The lot is a seeded draw (FNV-1a over `lotSeed`, as `rankPool`'s lot), so the
 * same input gives the same sheet and the API can store the seed it used.
 */

import { z } from 'zod';

import {
  bracketFromLines,
  bracketSize,
  seedLines,
  type DrawMatch,
  type TournamentMatchBracket,
} from './tournament-draws.js';
import { lotValue } from './tournament-standings.js';

/*
 * ---------------------------------------------------------------------------
 * USTA seed and bye lines
 * ---------------------------------------------------------------------------
 */

/** The most seeds USTA allows for `n` entrants: a power of two, ≤ n ÷ 3 (2 allowed), ≤ 16. */
export function ustaMaxSeeds(n: number): number {
  if (!Number.isInteger(n) || n < 2) return 0;
  const cap = Math.min(16, bracketSize(n) / 2, Math.max(2, Math.floor(n / 3)));
  let seeds = 1;
  while (seeds * 2 <= cap) seeds *= 2;
  return seeds;
}

/**
 * The seed line groups of a sheet of `size` lines (1-based): `[[1], [size],
 * [lines of 3–4], [lines of 5–8], …]` up to `size / 2` positions. Within a group
 * the lines are ascending; which seed of the group takes which is the lot's.
 */
export function ustaSeedLineGroups(size: number): number[][] {
  if (size < 2 || (size & (size - 1)) !== 0) {
    throw new RangeError('size must be a power of two ≥ 2');
  }
  const groups: number[][] = [[1]];
  if (size >= 2) groups.push([size]);
  const taken = new Set<number>([1, size]);
  for (let sections = 4; size / sections >= 2; sections *= 2) {
    const span = size / sections;
    const group: number[] = [];
    for (let section = 0; section < sections; section += 1) {
      const first = section * span + 1;
      const last = (section + 1) * span;
      let occupied = false;
      for (let line = first; line <= last; line += 1) if (taken.has(line)) occupied = true;
      if (occupied) continue;
      group.push(section < sections / 2 ? first : last);
    }
    for (const line of group) taken.add(line);
    groups.push(group);
  }
  return groups;
}

/** Lines ordered so that taking any prefix spreads them across halves, then quarters, … */
function balanced(lines: readonly number[], low: number, high: number): number[] {
  if (lines.length <= 1 || high <= low) return [...lines];
  const middle = Math.floor((low + high) / 2);
  const top = balanced(
    lines.filter((line) => line <= middle),
    low,
    middle,
  );
  const bottom = balanced(
    lines.filter((line) => line > middle),
    middle + 1,
    high,
  );
  const out: number[] = [];
  for (let i = 0; i < Math.max(top.length, bottom.length); i += 1) {
    const x = top[i];
    const y = bottom[i];
    if (x !== undefined) out.push(x);
    if (y !== undefined) out.push(y);
  }
  return out;
}

/** The line a bye takes against the position on `line`: below it in the top half, above it in the bottom. */
function byeLineAgainst(line: number, size: number): number {
  return line <= size / 2 ? line + 1 : line - 1;
}

/** Entrant numbers in the order a seeded lot draws them. */
function byLot(numbers: readonly number[], lotSeed: string, tag: string): number[] {
  return numbers.toSorted(
    (x, y) =>
      lotValue(lotSeed, `${tag}:${String(x)}`) - lotValue(lotSeed, `${tag}:${String(y)}`) || x - y,
  );
}

export interface UstaDrawSheet {
  /** `lines[k]`: the entrant (1..n; 1..seeds are the seeds in order) on line k + 1, or `null` for a bye. */
  readonly lines: readonly (number | null)[];
  /** The bracket of that sheet: `n − 1` matches (a bye is never a match), plus an optional bronze. */
  readonly matches: readonly DrawMatch[];
}

/**
 * The USTA draw sheet for `n` entrants of whom the first `seeds` are seeded
 * (rules 1–4 above). `seeds` must be 0 or a power of two no larger than
 * `ustaMaxSeeds(n)`.
 */
export function ustaDrawSheet(
  n: number,
  options: { readonly seeds: number; readonly lotSeed: string; readonly thirdPlace?: boolean },
): UstaDrawSheet {
  if (!Number.isInteger(n) || n < 2) throw new RangeError('a draw needs at least two entrants');
  const { seeds, lotSeed } = options;
  if (
    !Number.isInteger(seeds) ||
    seeds < 0 ||
    seeds > ustaMaxSeeds(n) ||
    (seeds > 0 && (seeds & (seeds - 1)) !== 0)
  ) {
    throw new RangeError('seeds must be 0 or a power of two within ustaMaxSeeds(n)');
  }
  const size = bracketSize(n);
  const sheet: (number | null | undefined)[] = Array.from({ length: size }, () => undefined);
  const groups = ustaSeedLineGroups(size);

  // Rule 2: seeds onto their groups' lines, each group by lot; rule 3's order of positions.
  const positions: number[] = [];
  let next = 1;
  for (const group of groups) {
    const members = Array.from({ length: group.length }, (_, i) => next + i);
    next += group.length;
    if (members.every((seed) => seed <= seeds)) {
      const drawn = group.length === 1 ? members : byLot(members, lotSeed, 'seed');
      // `drawn[i]` takes the group's i-th line; the byes still go in seed order.
      const lineOf = new Map(drawn.map((seed, i) => [seed, group[i] ?? 0] as const));
      for (const seed of members) {
        const line = lineOf.get(seed) ?? 0;
        sheet[line - 1] = seed;
        positions.push(line);
      }
    } else {
      positions.push(...balanced(group, 1, size));
    }
  }

  // Rule 3: byes opposite the positions in order.
  const byes = size - n;
  for (const line of positions.slice(0, byes)) sheet[byeLineAgainst(line, size) - 1] = null;

  // Rule 4: the unseeded by lot onto the lines left, top to bottom.
  const unseeded = byLot(
    Array.from({ length: n - seeds }, (_, i) => seeds + 1 + i),
    lotSeed,
    'entrant',
  );
  let drawnIndex = 0;
  for (let line = 0; line < size; line += 1) {
    if (sheet[line] !== undefined) continue;
    sheet[line] = unseeded[drawnIndex] ?? null;
    drawnIndex += 1;
  }
  const lines = sheet.map((value) => value ?? null);
  return { lines, matches: bracketFromLines(lines, { thirdPlace: options.thirdPlace ?? false }) };
}

/*
 * ---------------------------------------------------------------------------
 * Double elimination (q1375)
 * ---------------------------------------------------------------------------
 */

/**
 * The grand final of a double elimination (Toornament's model, research
 * report): `none` — no grand final, the winners' bracket champion wins and the
 * losers' bracket champion is second; `single` — one grand final, its winner is
 * champion (the winners' champion can lose the title with one loss);
 * `double` — the grand final and a **conditional reset**, played only when the
 * losers' champion wins the first, so the title is lost only by a second loss.
 */
export const GRAND_FINAL_RESETS = ['none', 'single', 'double'] as const;
export const GrandFinalResetSchema = z.enum(GRAND_FINAL_RESETS);
export type GrandFinalReset = (typeof GRAND_FINAL_RESETS)[number];

/** The brackets a double elimination's matches sit in (`TOURNAMENT_MATCH_BRACKETS`). */
export type EliminationBracket = TournamentMatchBracket;

export type EliminationSource =
  | { readonly kind: 'seed'; readonly seed: number }
  | {
      readonly kind: 'winner' | 'loser';
      readonly bracket: EliminationBracket;
      readonly round: number;
      readonly slot: number;
    };

export interface EliminationMatch {
  readonly bracket: EliminationBracket;
  readonly round: number;
  readonly slot: number;
  readonly a: EliminationSource;
  readonly b: EliminationSource;
  /** The grand-final reset: played only when side `b` (the losers' champion) won the first. */
  readonly conditional?: true;
}

type Carry = EliminationSource | null;

/**
 * One round of pairs: positions 2k and 2k+1 meet when both hold somebody; one
 * alone is carried on (a bye, never a match); nobody carries nobody.
 */
function pairRound(
  bracket: EliminationBracket,
  round: number,
  items: readonly Carry[],
  matches: EliminationMatch[],
): { readonly carried: Carry[]; readonly losers: Carry[] } {
  const carried: Carry[] = [];
  const losers: Carry[] = [];
  let slot = 0;
  for (let i = 0; i < items.length; i += 2) {
    const a = items[i] ?? null;
    const b = items[i + 1] ?? null;
    if (a !== null && b !== null) {
      matches.push({ bracket, round, slot, a, b });
      carried.push({ kind: 'winner', bracket, round, slot });
      losers.push({ kind: 'loser', bracket, round, slot });
      slot += 1;
    } else {
      carried.push(a ?? b);
      losers.push(null);
    }
  }
  return { carried, losers };
}

/**
 * A double-elimination draw for `n` entrants (seeds 1..n on the standard
 * lines, byes to the top seeds and folded away). Matches come in an order that
 * can be played: the winners' bracket, then the losers' bracket round by round,
 * then the grand final.
 *
 * The losers' bracket of a sheet with `R` winners' rounds has `2(R − 1)`
 * rounds: round 1 pairs the winners' round-1 losers; each later winners' round
 * drops its losers into a round of their own against the survivors — in
 * reverse order on every other drop, so a player does not meet again at once
 * the one who beat them — and between drops the survivors pair up. A slot that
 * a bye left empty carries its opponent on. With `n` entrants there are
 * `2n − 3` matches before the grand final (`n − 1` + `n − 2`), then one grand
 * final (`single`), or one and a conditional reset (`double`).
 */
export function doubleEliminationBracket(
  n: number,
  options: { readonly reset: GrandFinalReset },
): EliminationMatch[] {
  if (!Number.isInteger(n) || n < 2) return [];
  const size = bracketSize(n);
  const rounds = Math.log2(size);
  const matches: EliminationMatch[] = [];

  // The winners' bracket on the standard lines.
  const sheet = seedLines(size).map((seed): Carry => (seed <= n ? { kind: 'seed', seed } : null));
  let winners: Carry[] = sheet;
  const dropped: Carry[][] = [];
  for (let round = 1; round <= rounds; round += 1) {
    const paired = pairRound('winners', round, winners, matches);
    winners = paired.carried;
    dropped[round] = paired.losers;
  }
  const winnersChampion = winners[0] ?? null;

  // The losers' bracket.
  let survivors: Carry[] = dropped[1] ?? [];
  let round = 0;
  if (rounds >= 2) {
    round += 1;
    survivors = pairRound('losers', round, survivors, matches).carried;
    for (let wbRound = 2; wbRound <= rounds; wbRound += 1) {
      const incoming = dropped[wbRound] ?? [];
      const ordered = wbRound % 2 === 0 ? incoming.toReversed() : incoming;
      const interleaved = survivors.flatMap((survivor, i) => [survivor, ordered[i] ?? null]);
      round += 1;
      survivors = pairRound('losers', round, interleaved, matches).carried;
      if (wbRound < rounds) {
        round += 1;
        survivors = pairRound('losers', round, survivors, matches).carried;
      }
    }
  }
  const losersChampion = survivors[0] ?? null;

  if (options.reset !== 'none' && winnersChampion !== null && losersChampion !== null) {
    matches.push({
      bracket: 'grand_final',
      round: 1,
      slot: 0,
      a: winnersChampion,
      b: losersChampion,
    });
    if (options.reset === 'double') {
      matches.push({
        bracket: 'grand_final',
        round: 2,
        slot: 0,
        a: { kind: 'winner', bracket: 'grand_final', round: 1, slot: 0 },
        b: { kind: 'loser', bracket: 'grand_final', round: 1, slot: 0 },
        conditional: true,
      });
    }
  }
  return matches;
}
