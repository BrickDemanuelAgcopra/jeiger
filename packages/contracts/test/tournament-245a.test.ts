/**
 * TASK-245a (`TRN-3`; PRD §12 q1374, q1375): the double-elimination draw as the
 * seat planner stores and advances it — winner/loser sources resolved across
 * brackets, the conditional grand-final reset voided when the winners'
 * champion takes the first grand final and re-opened when a correction flips
 * it — plus the format settings and the shared bracket grouping.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  DrawSourceSchema,
  GRAND_FINAL_RESETS,
  TournamentMatchViewSchema,
  doubleEliminationBracket,
  feederMatchIds,
  formatSettingsProblem,
  grandFinalResetOf,
  isConditionalReset,
  isFinalMatch,
  planSeats,
  seatChanges,
  seedingOf,
  tournamentEliminationSections,
  type GrandFinalReset,
  type MatchSide,
  type SeatMatch,
  type TournamentFormatSettings,
  type TournamentMatchStatus,
  type TournamentMatchView,
  type TournamentStageView,
} from '../src/index.js';

type Row = { -readonly [K in keyof SeatMatch]: SeatMatch[K] };

const entryOf = (seed: number): string => `e${String(seed)}`;

/** The stored rows of a double elimination of `n` entrants, as the draw writes them. */
function drawRows(n: number, reset: GrandFinalReset): Row[] {
  return doubleEliminationBracket(n, { reset }).map((match) => ({
    id: `${match.bracket}:${String(match.round)}:${String(match.slot)}`,
    stageKind: 'double_elimination',
    bracket: match.bracket,
    pool: null,
    round: match.round,
    slot: match.slot,
    thirdPlace: false,
    sourceA: match.a,
    sourceB: match.b,
    entryA: match.a.kind === 'seed' ? entryOf(match.a.seed) : null,
    entryB: match.b.kind === 'seed' ? entryOf(match.b.seed) : null,
    status: 'unassigned' as TournamentMatchStatus,
    winnerSide: null,
    outcome: null,
    games: [],
  }));
}

const plan = (rows: readonly SeatMatch[]) =>
  planSeats({ matches: rows, withdrawn: new Set(), order: ['matches_won', 'lot'], lotSeed: 'd' });

/** What the API's `advance` does: apply every change to an unstarted (or voided) match. */
function advance(rows: Row[]): void {
  for (const change of seatChanges(plan(rows), rows)) {
    if (change.started) continue;
    const row = rows.find((candidate) => candidate.id === change.matchId);
    if (row === undefined) continue;
    row.entryA = change.entryA;
    row.entryB = change.entryB;
    row.status = change.reset === 'void' ? 'void' : 'unassigned';
  }
}

function finish(row: Row, side: MatchSide): void {
  row.status = 'final';
  row.winnerSide = side;
  row.outcome = 'played';
}

const byId = (rows: readonly Row[], id: string): Row => {
  const row = rows.find((candidate) => candidate.id === id);
  if (row === undefined) throw new Error(`no ${id}`);
  return row;
};

/**
 * Plays the whole division: every playable match in order, the winner chosen
 * by `pick` from the two entries. Answers each entry's losses and the matches played.
 */
function playOut(
  rows: Row[],
  pick: (a: string, b: string, row: Row) => MatchSide,
): { readonly losses: Map<string, number>; readonly played: Row[] } {
  const losses = new Map<string, number>();
  const played: Row[] = [];
  advance(rows);
  for (let guard = 0; guard < 200; guard += 1) {
    const next = rows.find(
      (row) => row.status === 'unassigned' && row.entryA !== null && row.entryB !== null,
    );
    if (next === undefined) break;
    const side = pick(next.entryA ?? '', next.entryB ?? '', next);
    finish(next, side);
    const loser = side === 'a' ? next.entryB : next.entryA;
    if (loser !== null) losses.set(loser, (losses.get(loser) ?? 0) + 1);
    played.push(next);
    advance(rows);
  }
  return { losses, played };
}

describe('double elimination stored and advanced (q1375)', () => {
  it('plays a four-entry division to a reset when the losers’ champion takes the first grand final', () => {
    const rows = drawRows(4, 'double');
    // The top seed wins everything until the grand final, which the losers' champion takes.
    const { losses, played } = playOut(rows, (a, b, row) => {
      if (row.bracket === 'grand_final' && row.round === 1) return 'b';
      return Number(a.slice(1)) < Number(b.slice(1)) ? 'a' : 'b';
    });
    const reset = byId(rows, 'grand_final:2:0');
    expect(isConditionalReset(reset)).toBe(true);
    expect(played.map((row) => row.id).at(-1)).toBe('grand_final:2:0');
    expect(rows.every((row) => row.status === 'final')).toBe(true);
    // e1 lost the first grand final, then the reset decides it (e1 wins it under the pick).
    expect(reset.entryA).toBe(byId(rows, 'grand_final:1:0').entryB);
    expect(losses.get('e1')).toBe(1);
    expect([...losses.values()].filter((count) => count === 2)).toHaveLength(3);
  });

  it('voids the reset when the winners’ champion takes the first grand final, and re-opens it on a correction', () => {
    const rows = drawRows(4, 'double');
    playOut(rows, (a, b) => (Number(a.slice(1)) < Number(b.slice(1)) ? 'a' : 'b'));
    const first = byId(rows, 'grand_final:1:0');
    const reset = byId(rows, 'grand_final:2:0');
    expect(first.winnerSide).toBe('a');
    expect(reset).toMatchObject({ status: 'void', entryA: null, entryB: null });
    expect(plan(rows).resets.get(reset.id)).toBe(false);

    // A correction hands the first grand final to the losers' champion: re-opened, seated.
    first.winnerSide = 'b';
    const reopen = seatChanges(plan(rows), rows).find((change) => change.matchId === reset.id);
    expect(reopen).toEqual({
      matchId: reset.id,
      entryA: first.entryB,
      entryB: first.entryA,
      started: false,
      reset: 'reopen',
    });
    advance(rows);
    expect(reset).toMatchObject({ status: 'unassigned', entryA: first.entryB });

    // Flipped back while the reset is unstarted: voided again.
    first.winnerSide = 'a';
    advance(rows);
    expect(reset).toMatchObject({ status: 'void', entryA: null, entryB: null });

    // Flipped while the reset is being played: a started change, which needs a ruling.
    first.winnerSide = 'b';
    advance(rows);
    reset.status = 'called';
    first.winnerSide = 'a';
    expect(seatChanges(plan(rows), rows)).toEqual([
      { matchId: reset.id, entryA: null, entryB: null, started: true, reset: 'void' },
    ]);
  });

  it('holds the reset unknown while the first grand final is not final', () => {
    const rows = drawRows(4, 'double');
    const reset = byId(rows, 'grand_final:2:0');
    expect(plan(rows).resets.get(reset.id)).toBeNull();
    expect(seatChanges(plan(rows), rows).some((change) => change.matchId === reset.id)).toBe(false);
  });

  it('finds a losers’ bracket match’s feeders in the winners’ bracket', () => {
    const rows = drawRows(8, 'double');
    const dropIn = rows.find(
      (row) =>
        row.bracket === 'losers' &&
        (row.sourceA.kind === 'loser' || row.sourceB.kind === 'loser') &&
        row.round === 2,
    );
    if (dropIn === undefined) throw new Error('an eight-entry losers’ bracket has a drop-in round');
    const feeders = feederMatchIds(dropIn, rows);
    expect(feeders).toHaveLength(2);
    const brackets = new Set(feeders.map((id) => byId(rows, id).bracket));
    expect(brackets).toEqual(new Set(['winners', 'losers']));
  });

  it('names the grand final and its reset finals, or the winners’ final when there is none', () => {
    const double = drawRows(8, 'double');
    expect(double.filter((row) => isFinalMatch(row, double)).map((row) => row.id)).toEqual([
      'grand_final:1:0',
      'grand_final:2:0',
    ]);
    const none = drawRows(8, 'none');
    expect(none.filter((row) => isFinalMatch(row, none)).map((row) => row.id)).toEqual([
      'winners:3:0',
    ]);
  });

  it('ends every division: two losses out, the champion lost at most once (property)', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 2, max: 16 }),
        fc.constantFrom(...GRAND_FINAL_RESETS),
        fc.array(fc.boolean(), { minLength: 64, maxLength: 64 }),
        (n, reset, coins) => {
          const rows = drawRows(n, reset);
          let toss = 0;
          const { losses } = playOut(rows, () => {
            toss += 1;
            return coins[toss % coins.length] === true ? 'a' : 'b';
          });
          expect(rows.every((row) => row.status === 'final' || row.status === 'void')).toBe(true);
          const counts = Array.from({ length: n }, (_, i) => losses.get(entryOf(i + 1)) ?? 0);
          expect(Math.max(...counts)).toBeLessThanOrEqual(2);
          const resetRow = rows.find(isConditionalReset);
          const first = rows.find((row) => row.bracket === 'grand_final' && row.round === 1);
          if (resetRow !== undefined && first !== undefined) {
            // The reset is played exactly when the losers' champion took the first grand final.
            expect(resetRow.status === 'final').toBe(first.winnerSide === 'b');
          }
          if (reset === 'double') {
            // Nobody is champion with two losses; everybody else has two.
            expect(counts.filter((count) => count < 2)).toHaveLength(1);
          }
          if (reset === 'none') {
            // The winners' champion is unbeaten, the losers' champion lost once.
            expect(counts.filter((count) => count === 0)).toHaveLength(1);
            expect(counts.filter((count) => count === 1)).toHaveLength(1);
          }
        },
      ),
      { numRuns: 150 },
    );
  });
});

describe('format settings (q1374, q1375)', () => {
  const none: TournamentFormatSettings = {
    pools: null,
    qualifiersPerPool: null,
    thirdPlace: false,
  };

  it('takes a grand-final reset on a double elimination only, double by default', () => {
    expect(formatSettingsProblem('double_elimination', none, 8)).toBeNull();
    expect(grandFinalResetOf(none)).toBe('double');
    expect(
      formatSettingsProblem('double_elimination', { ...none, grandFinalReset: 'single' }, 8),
    ).toBeNull();
    expect(
      formatSettingsProblem('single_elimination', { ...none, grandFinalReset: 'single' }, 8),
    ).toBe('reset_not_allowed');
    expect(formatSettingsProblem('double_elimination', { ...none, thirdPlace: true }, 8)).toBe(
      'third_place_not_allowed',
    );
  });

  it('takes USTA seeding on a single elimination only, standard by default', () => {
    expect(seedingOf(none)).toBe('standard');
    expect(formatSettingsProblem('single_elimination', { ...none, seeding: 'usta' }, 8)).toBeNull();
    expect(formatSettingsProblem('round_robin', { ...none, seeding: 'usta' }, 8)).toBe(
      'seeding_not_allowed',
    );
    expect(formatSettingsProblem('round_robin', { ...none, seeding: 'standard' }, 8)).toBeNull();
  });
});

describe('the wire (q1375)', () => {
  it('a winner/loser source may name its bracket; a strict view omits it for other stages', () => {
    expect(
      DrawSourceSchema.parse({ kind: 'loser', bracket: 'winners', round: 2, slot: 1 }),
    ).toEqual({ kind: 'loser', bracket: 'winners', round: 2, slot: 1 });
    expect(DrawSourceSchema.safeParse({ kind: 'seed', seed: 1, bracket: 'winners' }).success).toBe(
      false,
    );
    const match = {
      id: '00000000-0000-4000-8000-000000000001',
      pool: null,
      round: 1,
      slot: 0,
      entryA: null,
      entryB: null,
      sourceA: { kind: 'seed', seed: 1 },
      sourceB: { kind: 'seed', seed: 2 },
      thirdPlace: false,
      status: 'unassigned',
      winnerEntry: null,
    };
    expect(TournamentMatchViewSchema.parse(match)).not.toHaveProperty('bracket');
    expect(TournamentMatchViewSchema.parse({ ...match, bracket: 'losers' }).bracket).toBe('losers');
  });

  it('groups a stage into winners, losers and grand final, each round by slot', () => {
    const rows = drawRows(4, 'double');
    const stage: TournamentStageView = {
      id: '00000000-0000-4000-8000-000000000002',
      ordinal: 1,
      kind: 'double_elimination',
      status: 'generated',
      matches: rows.toReversed().map((row, index): TournamentMatchView => {
        const view: TournamentMatchView = {
          id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
          pool: null,
          round: row.round,
          slot: row.slot,
          entryA: null,
          entryB: null,
          sourceA: row.sourceA,
          sourceB: row.sourceB,
          thirdPlace: false,
          status: 'unassigned',
          winnerEntry: null,
        };
        if (row.bracket !== null && row.bracket !== undefined) view.bracket = row.bracket;
        return view;
      }),
    };
    const sections = tournamentEliminationSections(stage);
    expect(sections.map((section) => section.bracket)).toEqual([
      'winners',
      'losers',
      'grand_final',
    ]);
    expect(sections[0]?.rounds.map((round) => [round.round, round.fromEnd])).toEqual([
      [1, 1],
      [2, 0],
    ]);
    expect(sections[0]?.rounds[0]?.matches.map((match) => match.slot)).toEqual([0, 1]);
    expect(sections[2]?.rounds.map((round) => round.round)).toEqual([1, 2]);
  });
});
