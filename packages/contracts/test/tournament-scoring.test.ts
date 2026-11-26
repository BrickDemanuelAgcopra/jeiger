/**
 * Advancement, scheduling checks and standing explanations (`TRN-6`, `TRN-7`,
 * `TRN-8`; TASK-244d, PDD §8.14 "Scoring").
 */

import { describe, expect, it } from 'vitest';

import {
  PICKLEBALL_USAP_2026_PRESET,
  TournamentMatchDetailViewSchema,
  courtKey,
  feederMatchIds,
  isFinalMatch,
  matchHasStarted,
  planSeats,
  poolsToKnockout,
  rankPool,
  scheduleProblems,
  seatChanges,
  singleEliminationBracket,
  standingExplanation,
  type MatchSide,
  type ScheduleSlot,
  type SeatMatch,
  type TournamentMatchStatus,
} from '../src/index.js';

const ORDER = PICKLEBALL_USAP_2026_PRESET.tiebreakOrder;

/** Epoch milliseconds, `minutes` after 15:00 UTC on the tournament day. */
const at = (minutes: number) => Date.parse('2027-01-16T15:00:00.000Z') + minutes * 60_000;

/** A four-entry bracket as rows: semifinals seeded, the final from their winners. */
function bracket(): SeatMatch[] {
  return singleEliminationBracket(4).map((match) => ({
    id: `m${String(match.round)}-${String(match.slot)}`,
    stageKind: 'single_elimination',
    pool: null,
    round: match.round,
    slot: match.slot,
    thirdPlace: false,
    sourceA: match.a,
    sourceB: match.b,
    entryA: match.a.kind === 'seed' ? `e${String(match.a.seed)}` : null,
    entryB: match.b.kind === 'seed' ? `e${String(match.b.seed)}` : null,
    status: 'unassigned',
    winnerSide: null,
    outcome: null,
    games: [],
  }));
}

function finished(match: SeatMatch, winner: MatchSide, status: TournamentMatchStatus = 'final') {
  return Object.assign({}, match, {
    status,
    winnerSide: winner,
    outcome: 'played' as const,
    games:
      winner === 'a'
        ? [
            { a: 11, b: 4 },
            { a: 11, b: 4 },
          ]
        : [
            { a: 4, b: 11 },
            { a: 4, b: 11 },
          ],
  });
}

const plan = (matches: readonly SeatMatch[]) =>
  planSeats({ matches, withdrawn: new Set(), order: ORDER, lotSeed: 'division' });

describe('advancement (planSeats)', () => {
  it('seats a final only from final results; a disputed semifinal holds it', () => {
    const [semi0, semi1, final] = bracket();
    if (semi0 === undefined || semi1 === undefined || final === undefined) throw new Error('3');
    const disputed = [finished(semi0, 'a', 'disputed'), finished(semi1, 'b'), final];
    expect(plan(disputed).seats.get(final.id)).toEqual({ entryA: null, entryB: 'e3' });
    const decided = [finished(semi0, 'a'), finished(semi1, 'b'), final];
    expect(plan(decided).seats.get(final.id)).toEqual({ entryA: 'e1', entryB: 'e3' });
    expect(seatChanges(plan(decided), decided)).toEqual([
      { matchId: final.id, entryA: 'e1', entryB: 'e3', started: false },
    ]);
  });

  it('marks a change that reaches a started match as started, and leaves void alone', () => {
    const [semi0, semi1, final] = bracket();
    if (semi0 === undefined || semi1 === undefined || final === undefined) throw new Error('3');
    const playing = Object.assign({}, final, {
      entryA: 'e1',
      entryB: 'e3',
      status: 'in_progress' as const,
    });
    const corrected = [finished(semi0, 'b'), finished(semi1, 'b'), playing];
    expect(seatChanges(plan(corrected), corrected)).toEqual([
      { matchId: final.id, entryA: 'e4', entryB: 'e3', started: true },
    ]);
    const voided = [
      finished(semi0, 'b'),
      finished(semi1, 'b'),
      { ...playing, status: 'void' as const },
    ];
    expect(seatChanges(plan(voided), voided)).toEqual([]);
    expect(matchHasStarted('scheduled')).toBe(false);
    expect(matchHasStarted('called')).toBe(true);
    expect(matchHasStarted('void')).toBe(false);
  });

  it('seeds a knockout from pool places only once every pool match is final', () => {
    const draw = poolsToKnockout(8, { pools: 2, qualifiersPerPool: 2 });
    const poolRows: SeatMatch[] = draw.poolRounds.flatMap((rounds, pool) =>
      rounds.flatMap((round, index) =>
        round.pairs.map(([x, y], slot) => ({
          id: `p${String(pool)}-${String(index)}-${String(slot)}`,
          stageKind: 'pools' as const,
          pool,
          round: index + 1,
          slot,
          thirdPlace: false,
          sourceA: { kind: 'seed' as const, seed: x },
          sourceB: { kind: 'seed' as const, seed: y },
          entryA: `e${String(x)}`,
          entryB: `e${String(y)}`,
          status: 'unassigned' as const,
          winnerSide: null,
          outcome: null,
          games: [],
        })),
      ),
    );
    const knockout: SeatMatch[] = draw.knockout.map((match) => ({
      id: `k${String(match.round)}-${String(match.slot)}`,
      stageKind: 'single_elimination',
      pool: null,
      round: match.round,
      slot: match.slot,
      thirdPlace: false,
      sourceA: match.a,
      sourceB: match.b,
      entryA: null,
      entryB: null,
      status: 'unassigned',
      winnerSide: null,
      outcome: null,
      games: [],
    }));
    // The lower seed number wins every pool match.
    const played = poolRows.map((row) =>
      finished(row, Number(row.entryA?.slice(1)) < Number(row.entryB?.slice(1)) ? 'a' : 'b'),
    );
    const [last, ...rest] = played.toReversed();
    if (last === undefined) throw new Error('pool matches');
    const pending = [...rest.toReversed(), { ...last, status: 'awaiting_confirmation' as const }];
    expect(plan([...pending, ...knockout]).poolsComplete).toBe(false);
    expect(seatChanges(plan([...pending, ...knockout]), [...pending, ...knockout])).toEqual([]);

    const done = plan([...played, ...knockout]);
    expect(done.poolsComplete).toBe(true);
    // Pool A is seeds 1, 4, 5, 8 and pool B 2, 3, 6, 7 (snake): A1 v B2, B1 v A2.
    expect(done.poolPlaces.get(0)).toEqual(['e1', 'e4', 'e5', 'e8']);
    expect(done.seats.get('k1-0')).toEqual({ entryA: 'e1', entryB: 'e3' });
    expect(done.seats.get('k1-1')).toEqual({ entryA: 'e2', entryB: 'e4' });
    // A withdrawn entry's pool results leave the table, and the places move up.
    const withdrawn = planSeats({
      matches: [...played, ...knockout],
      withdrawn: new Set(['e4']),
      order: ORDER,
      lotSeed: 'division',
    });
    expect(withdrawn.poolPlaces.get(0)).toEqual(['e1', 'e5', 'e8']);
    const [semifinal] = knockout;
    if (semifinal === undefined) throw new Error('a knockout');
    expect(feederMatchIds(semifinal, [...played, ...knockout])).toHaveLength(12);
  });

  it('names the final, which may play a different number of games', () => {
    const rows = bracket();
    expect(rows.map((row) => isFinalMatch(row, rows))).toEqual([false, false, true]);
    const final = rows[2];
    if (final === undefined) throw new Error('a final');
    expect(feederMatchIds(final, rows).toSorted()).toEqual(['m1-0', 'm1-1']);
  });
});

describe('scheduling checks (scheduleProblems)', () => {
  const slot = (
    matchId: string,
    minutes: number,
    players: string[],
    court: string | null,
    dependsOn: string[] = [],
  ): ScheduleSlot => ({ matchId, startMs: at(minutes), minutes: 25, court, players, dependsOn });

  it('finds a player twice at once, short rest, a court twice and stage order', () => {
    const booked = [slot('m1', 0, ['ana', 'ben'], 'Court 1')];
    expect(scheduleProblems([slot('m2', 10, ['ana', 'cy'], 'Court 2')], booked, 15)).toEqual([
      { kind: 'player_overlap', matchId: 'm2', otherMatchId: 'm1', userId: 'ana' },
    ]);
    expect(scheduleProblems([slot('m2', 30, ['ana', 'cy'], 'Court 2')], booked, 15)).toEqual([
      { kind: 'player_rest', matchId: 'm2', otherMatchId: 'm1', userId: 'ana' },
    ]);
    expect(scheduleProblems([slot('m2', 40, ['ana', 'cy'], 'Court 2')], booked, 15)).toEqual([]);
    expect(scheduleProblems([slot('m2', 20, ['cy', 'dee'], ' court 1 ')], booked, 15)).toEqual([
      { kind: 'court_overlap', matchId: 'm2', otherMatchId: 'm1' },
    ]);
    expect(scheduleProblems([slot('m2', 20, ['cy'], 'Court 2', ['m1'])], booked, 0)).toEqual([
      { kind: 'stage_order', matchId: 'm2', otherMatchId: 'm1' },
    ]);
    // Two candidates in one call are checked against each other too.
    expect(
      scheduleProblems(
        [slot('m2', 0, ['ana'], 'Court 2'), slot('m3', 0, ['ana'], 'Court 3')],
        [],
        15,
      ).map((problem) => problem.kind),
    ).toEqual(['player_overlap', 'player_overlap']);
    expect(courtKey('  Court 1 ')).toBe('court 1');
  });
});

describe('standing explanations', () => {
  it('says which criterion placed each entry', () => {
    const standings = rankPool({
      entries: ['a', 'b', 'c'],
      results: [
        { a: 'a', b: 'b', winner: 'a', outcome: 'played', games: [{ a: 11, b: 0 }] },
        { a: 'b', b: 'c', winner: 'a', outcome: 'played', games: [{ a: 11, b: 9 }] },
        { a: 'c', b: 'a', winner: 'a', outcome: 'played', games: [{ a: 11, b: 5 }] },
      ],
      order: ORDER,
      lotSeed: 'seed',
    });
    expect(standings.map((row) => row.entryId)).toEqual(['a', 'c', 'b']);
    expect(standings.map(standingExplanation)).toEqual([
      'Level on the criteria before; placed by points won and lost (16–11).',
      'Level on the criteria before; placed by points won and lost (20–16).',
      'Level on the criteria before; placed by points won and lost (11–20).',
    ]);
  });
});

describe('the match view', () => {
  it('is strict', () => {
    const view = {
      id: '11111111-1111-4111-8111-111111111111',
      tournamentId: '11111111-1111-4111-8111-111111111112',
      divisionId: '11111111-1111-4111-8111-111111111113',
      divisionName: 'Singles',
      stageId: '11111111-1111-4111-8111-111111111114',
      stageKind: 'round_robin',
      pool: null,
      round: 1,
      slot: 0,
      thirdPlace: false,
      entryA: null,
      entryB: null,
      status: 'unassigned',
      winnerEntry: null,
      outcome: null,
      games: [],
      courtLabel: null,
      scheduledAt: null,
      scheduleVersion: 0,
      confirmDueAt: null,
      reportedBySide: null,
      rulingRequired: false,
      latestResult: null,
      viewer: {
        side: null,
        staffRole: null,
        canReport: false,
        canConfirm: false,
        canDispute: false,
        canRule: false,
        canCorrect: false,
        canSchedule: false,
        canCall: false,
        canStart: false,
      },
    };
    expect(TournamentMatchDetailViewSchema.parse(view)).toEqual(view);
    expect(TournamentMatchDetailViewSchema.safeParse({ ...view, extra: 1 }).success).toBe(false);
  });
});
