/**
 * R3 of the tournament engine (`TRN-4`, `TRN-6`, `TRN-10`; TASK-246, PRD §12
 * q1381–q1385): volleyball and basketball rulesets and validators, match points
 * by set score, FIBA's criteria and the capped differential, rosters, and the
 * constraint scheduler — work teams, coaches, per-day caps and shared floors.
 */

import { describe, expect, it } from 'vitest';

import {
  BASKETBALL_FIBA_2026_PRESET,
  BASKETBALL_FIBA_3X3_2026_PRESET,
  GameScoreSchema,
  RULESET_SPORTS,
  TOURNAMENT_MEMBER_ROLES,
  TOURNAMENT_SPORT_FLAGS,
  TournamentCourtGroupsSchema,
  TournamentRulesetSettingsSchema,
  VOLLEYBALL_FIVB_2025_PRESET,
  VOLLEYBALL_USAV_2026_PRESET,
  VolleyballRulesetSchema,
  basketballScoreProblem,
  cappedBasketballRow,
  holdsRosterPlace,
  maxMatchRows,
  rankPool,
  rosterCounts,
  rosterProblem,
  rosterShort,
  scheduleProblems,
  scheduleRulesOf,
  setPointsOf,
  standingExplanation,
  standingGamesFor,
  teamRulesOf,
  tournamentRosterActions,
  validateBasketballMatch,
  validateMatchReport,
  validateVolleyballMatch,
  type GameScore,
  type MatchReport,
  type MatchSide,
  type PoolResult,
  type ScheduleSlot,
  type TournamentEntryMemberView,
  type TournamentEntryView,
} from '../src/index.js';

const FIVB = VOLLEYBALL_FIVB_2025_PRESET;
const USAV = VOLLEYBALL_USAV_2026_PRESET;
const FIBA = BASKETBALL_FIBA_2026_PRESET;
const FIBA3 = BASKETBALL_FIBA_3X3_2026_PRESET;
const g = (a: number, b: number): GameScore => ({ a, b });
const played = (games: GameScore[], winner: MatchSide | null = null): MatchReport => ({
  outcome: 'played',
  games,
  winner,
});

describe('R3 sports (q1361, q1381, q1382)', () => {
  it('volleyball and basketball have schemas, presets and flags', () => {
    expect(RULESET_SPORTS).toContain('volleyball');
    expect(RULESET_SPORTS).toContain('basketball');
    expect(TOURNAMENT_SPORT_FLAGS.volleyball).toBe('tournaments_volleyball');
    expect(TOURNAMENT_SPORT_FLAGS.basketball).toBe('tournaments_basketball');
    for (const preset of [FIVB, USAV, FIBA, FIBA3]) {
      expect(TournamentRulesetSettingsSchema.parse(preset)).toEqual(preset);
      expect(preset.entryKinds).toEqual(['team']);
    }
  });

  it('a team sport refuses singles, a minimum above the maximum and a cap below its target', () => {
    expect(
      TournamentRulesetSettingsSchema.safeParse({ ...FIVB, entryKinds: ['singles'] }).success,
    ).toBe(false);
    expect(VolleyballRulesetSchema.safeParse({ ...FIVB, rosterMin: 15 }).success).toBe(false);
    expect(VolleyballRulesetSchema.safeParse({ ...FIVB, pointCap: 25 }).success).toBe(false);
    expect(VolleyballRulesetSchema.safeParse({ ...FIVB, pointCap: 27 }).success).toBe(true);
  });

  it('a coach is a member role (q1383)', () => {
    expect(TOURNAMENT_MEMBER_ROLES).toContain('coach');
  });

  it('a row may report a basketball score up to 199', () => {
    expect(GameScoreSchema.safeParse(g(112, 99)).success).toBe(true);
    expect(GameScoreSchema.safeParse(g(200, 99)).success).toBe(false);
  });

  it('the roster and schedule rules read the ruleset, and other sports have none', () => {
    expect(teamRulesOf(FIVB)).toEqual({ rosterMin: 6, rosterMax: 14, coachesMax: 3 });
    expect(teamRulesOf(FIBA3)).toEqual({ rosterMin: 3, rosterMax: 4, coachesMax: 0 });
    expect(scheduleRulesOf(USAV)).toEqual({ minRestMinutes: null, maxMatchesPerDay: 3 });
    expect(maxMatchRows(FIVB)).toBe(5);
    expect(maxMatchRows(USAV)).toBe(3);
    expect(maxMatchRows(FIBA)).toBe(1);
  });
});

describe('volleyball scores (q1381)', () => {
  it('accepts a straight-sets win and a five-set win with the fifth to 15', () => {
    const three = validateVolleyballMatch(FIVB, played([g(25, 23), g(25, 20), g(25, 18)]));
    expect(three).toMatchObject({ ok: true, winner: 'a', gamesWon: { a: 3, b: 0 } });
    const five = validateVolleyballMatch(
      FIVB,
      played([g(25, 23), g(20, 25), g(25, 22), g(23, 25), g(15, 13)]),
    );
    expect(five).toMatchObject({ ok: true, winner: 'a', gamesWon: { a: 3, b: 2 } });
    expect(validateMatchReport(FIVB, played([g(25, 23), g(25, 20), g(25, 18)])).ok).toBe(true);
  });

  it('refuses a set won by one, an unfinished set and a deciding set played to 25', () => {
    expect(validateVolleyballMatch(FIVB, played([g(25, 24)]))).toMatchObject({
      ok: false,
      problem: 'game_margin',
    });
    expect(validateVolleyballMatch(FIVB, played([g(15, 13)]))).toMatchObject({
      ok: false,
      problem: 'game_not_finished',
    });
    const deciding = validateVolleyballMatch(
      FIVB,
      played([g(25, 23), g(20, 25), g(25, 22), g(23, 25), g(25, 13)]),
    );
    expect(deciding).toMatchObject({ ok: false, problem: 'game_over_target', game: 4 });
  });

  it('a cap ends a set by one point at the cap', () => {
    const capped = { ...USAV, pointCap: 27 };
    expect(validateVolleyballMatch(capped, played([g(27, 26), g(25, 20)])).ok).toBe(true);
    expect(validateVolleyballMatch(USAV, played([g(27, 26), g(25, 20)]))).toMatchObject({
      ok: false,
      problem: 'game_margin',
    });
  });

  it('a forfeit names its winner and carries no sets', () => {
    const forfeit = validateVolleyballMatch(FIVB, { outcome: 'forfeit', games: [], winner: 'b' });
    expect(forfeit).toMatchObject({ ok: true, winner: 'b', outcome: 'forfeit' });
  });
});

describe('basketball scores (q1382)', () => {
  it('a played game is one untied row', () => {
    expect(validateBasketballMatch(FIBA, played([g(88, 79)]))).toMatchObject({
      ok: true,
      winner: 'a',
      points: { a: 88, b: 79 },
    });
    expect(validateBasketballMatch(FIBA, played([g(80, 80)]))).toMatchObject({
      ok: false,
      problem: 'game_tied',
    });
    expect(validateBasketballMatch(FIBA, played([]))).toMatchObject({
      ok: false,
      problem: 'too_few_games',
    });
    expect(validateBasketballMatch(FIBA, played([g(40, 38), g(45, 41)]))).toMatchObject({
      ok: false,
      problem: 'games_after_decided',
    });
    expect(validateBasketballMatch(FIBA, played([g(70, 60)], 'b'))).toMatchObject({
      ok: false,
      problem: 'winner_mismatch',
    });
  });

  it('3x3 stops at 21 in regular time, or an overtime won by two points', () => {
    expect(basketballScoreProblem(FIBA3, g(21, 15))).toBeNull();
    expect(basketballScoreProblem(FIBA3, g(22, 19))).toBeNull();
    expect(basketballScoreProblem(FIBA3, g(22, 21))).toBeNull();
    expect(basketballScoreProblem(FIBA3, g(17, 15))).toBeNull();
    expect(basketballScoreProblem(FIBA3, g(23, 15))).toBe('game_over_target');
    expect(basketballScoreProblem(FIBA3, g(21, 21))).toBe('game_tied');
    expect(validateMatchReport(FIBA3, played([g(23, 15)])).ok).toBe(false);
  });

  it('a forfeit names its winner and may carry the score it stopped at', () => {
    expect(
      validateBasketballMatch(FIBA, { outcome: 'forfeit', games: [g(20, 0)], winner: 'a' }),
    ).toMatchObject({ ok: true, winner: 'a', outcome: 'forfeit' });
    expect(validateBasketballMatch(FIBA, { outcome: 'forfeit', games: [], winner: null })).toEqual({
      ok: false,
      problem: 'winner_required',
    });
  });

  it('a capped differential counts a margin at most the cap', () => {
    expect(cappedBasketballRow(15, g(80, 40))).toEqual(g(55, 40));
    expect(cappedBasketballRow(15, g(40, 80))).toEqual(g(40, 55));
    expect(cappedBasketballRow(15, g(60, 50))).toEqual(g(60, 50));
    expect(cappedBasketballRow(null, g(80, 40))).toEqual(g(80, 40));
    const capped = standingGamesFor({ ...FIBA, differentialCap: 15 });
    expect(capped([g(80, 40)])).toEqual([g(55, 40)]);
    expect(standingGamesFor(FIBA)([g(80, 40)])).toEqual([g(80, 40)]);
  });
});

/** A pool result whose winner is the side that won more rows. */
function result(a: string, b: string, games: GameScore[]): PoolResult {
  const aRows = games.filter((game) => game.a > game.b).length;
  return { a, b, winner: aRows * 2 > games.length ? 'a' : 'b', outcome: 'played', games };
}

describe('standings (q1381, q1382)', () => {
  it('match points by set score: 3–0 and 3–1 are 3/0, 3–2 is 2/1, a forfeit 3/0', () => {
    const points = setPointsOf(
      ['a', 'b', 'c', 'd'],
      [
        result('a', 'b', [g(25, 20), g(25, 20), g(25, 20)]),
        result('a', 'c', [g(25, 20), g(20, 25), g(25, 20), g(25, 20)]),
        result('b', 'c', [g(25, 20), g(20, 25), g(25, 20), g(20, 25), g(15, 10)]),
        { a: 'c', b: 'd', winner: 'a', outcome: 'forfeit', games: [] },
      ],
    );
    expect(Object.fromEntries(points)).toEqual({ a: 6, b: 2, c: 4, d: 0 });
  });

  it('two teams level on wins are separated by set points before set ratio', () => {
    // a and b each win twice: a's wins went to five sets (2 + 2), b's were in three (3 + 3).
    const results = [
      result('a', 'c', [g(25, 20), g(20, 25), g(25, 20), g(20, 25), g(15, 10)]),
      result('a', 'd', [g(25, 20), g(20, 25), g(25, 20), g(20, 25), g(15, 10)]),
      result('b', 'c', [g(25, 20), g(25, 20), g(25, 20)]),
      result('b', 'd', [g(25, 20), g(25, 20), g(25, 20)]),
      result('c', 'd', [g(25, 20), g(25, 20), g(25, 20)]),
    ];
    const standings = rankPool({
      entries: ['a', 'b', 'c', 'd'],
      results,
      order: FIVB.tiebreakOrder,
      lotSeed: 'pool',
    });
    expect(standings.map((row) => row.entryId).slice(0, 2)).toEqual(['b', 'a']);
    const first = standings[0];
    expect(first?.decidedBy).toBe('set_points');
    if (first !== undefined) expect(standingExplanation(first)).toMatch(/set score/);
  });

  it('FIBA: level on classification points, the tied teams are split by their own point difference', () => {
    // A three-way tie on 2 wins each in a four-team group; d lost every game.
    const results = [
      result('a', 'b', [g(70, 60)]),
      result('b', 'c', [g(70, 65)]),
      result('c', 'a', [g(70, 68)]),
      result('a', 'd', [g(90, 40)]),
      result('b', 'd', [g(60, 59)]),
      result('c', 'd', [g(61, 60)]),
    ];
    const standings = rankPool({
      entries: ['a', 'b', 'c', 'd'],
      results,
      order: FIBA.tiebreakOrder,
      lotSeed: 'group',
    });
    // Among a, b, c: a +8, b −5, c −3.
    expect(standings.map((row) => row.entryId)).toEqual(['a', 'c', 'b', 'd']);
    expect(standings[0]?.decidedBy).toBe('head_to_head_point_differential');
  });

  it('3x3: level on wins and head-to-head, more points scored ranks higher', () => {
    const results = [
      result('a', 'b', [g(21, 10)]),
      result('b', 'c', [g(21, 19)]),
      result('c', 'a', [g(15, 14)]),
    ];
    const standings = rankPool({
      entries: ['a', 'b', 'c'],
      results,
      order: FIBA3.tiebreakOrder,
      lotSeed: 'pool',
    });
    // Points scored: a 35, b 31, c 34.
    expect(standings.map((row) => row.entryId)).toEqual(['a', 'c', 'b']);
    expect(standings[0]?.decidedBy).toBe('points_scored');
  });
});

const MINUTE = 60_000;
const at = (hour: number, minute = 0): number => Date.UTC(2026, 11, 5, hour, minute);
function slot(matchId: string, startMs: number, extra: Partial<ScheduleSlot> = {}): ScheduleSlot {
  return { matchId, startMs, minutes: 60, court: null, players: [], dependsOn: [], ...extra };
}

describe('the constraint scheduler (q1384, q1385)', () => {
  it('a team assigned to work a match is never scheduled to play at that time (acceptance)', () => {
    const work = slot('m1', at(10), {
      court: 'Court 1',
      entries: ['t1', 't2'],
      players: ['u1', 'u2'],
      workEntryId: 't3',
    });
    const overlapping = slot('m2', at(10, 30), {
      court: 'Court 2',
      entries: ['t3', 't4'],
      players: ['u3', 'u4'],
    });
    expect(scheduleProblems([overlapping], [work], 0)).toContainEqual({
      kind: 'work_conflict',
      matchId: 'm2',
      otherMatchId: 'm1',
      entryId: 't3',
    });
    // Both ways: naming the work team after its own match is on the clock is refused too.
    expect(scheduleProblems([work], [overlapping], 0)).toContainEqual(
      expect.objectContaining({ kind: 'work_conflict', matchId: 'm1', entryId: 't3' }),
    );
    // Once the work is over, the team plays.
    const later = slot('m2', at(11), { court: 'Court 2', entries: ['t3', 't4'] });
    expect(scheduleProblems([later], [work], 0)).toEqual([]);
  });

  it('a team never works two matches at once, nor its own match', () => {
    const one = slot('m1', at(10), { court: 'Court 1', entries: ['t1', 't2'], workEntryId: 't3' });
    const two = slot('m2', at(10), { court: 'Court 2', entries: ['t4', 't5'], workEntryId: 't3' });
    expect(scheduleProblems([two], [one], 0)).toContainEqual(
      expect.objectContaining({ kind: 'work_conflict', entryId: 't3' }),
    );
    const own = slot('m3', at(12), { court: 'Court 1', entries: ['t1', 't2'], workEntryId: 't1' });
    expect(scheduleProblems([own], [], 0)).toEqual([
      { kind: 'work_self', matchId: 'm3', otherMatchId: 'm3', entryId: 't1' },
    ]);
  });

  it('a coach of two teams is never in two matches at once, nor coaching while playing', () => {
    const one = slot('m1', at(10), { court: 'Court 1', coaches: ['coach'] });
    const two = slot('m2', at(10, 15), { court: 'Court 2', coaches: ['coach'] });
    expect(scheduleProblems([two], [one], 0)).toEqual([
      { kind: 'coach_overlap', matchId: 'm2', otherMatchId: 'm1', userId: 'coach' },
    ]);
    const playing = slot('m3', at(10, 15), { court: 'Court 3', players: ['coach'] });
    expect(scheduleProblems([playing], [one], 0)).toEqual([
      { kind: 'coach_overlap', matchId: 'm3', otherMatchId: 'm1', userId: 'coach' },
    ]);
    // A coach needs no rest: back to back is fine.
    const next = slot('m4', at(11), { court: 'Court 2', coaches: ['coach'] });
    expect(scheduleProblems([next], [one], 60)).toEqual([]);
  });

  it('an entry over its matches in one local day is refused; the day is the caller’s', () => {
    const field = [
      slot('m1', at(9), { court: 'A', entries: ['t1', 't2'] }),
      slot('m2', at(11), { court: 'A', entries: ['t1', 't3'] }),
    ];
    const third = slot('m3', at(14), { court: 'A', entries: ['t1', 't4'] });
    expect(scheduleProblems([third], field, 0, { maxMatchesPerDay: 3 })).toEqual([]);
    expect(scheduleProblems([third], field, 0, { maxMatchesPerDay: 2 })).toContainEqual(
      expect.objectContaining({ kind: 'daily_cap', matchId: 'm3', entryId: 't1' }),
    );
    // Another day by the caller's clock: no cap reached.
    const dayOf = (ms: number): string => (ms >= at(13) ? 'tomorrow' : 'today');
    expect(scheduleProblems([third], field, 0, { maxMatchesPerDay: 2, dayOf })).toEqual([]);
  });

  it('two courts of one shared floor are never used at once; one court double-booked is a court overlap', () => {
    const one = slot('m1', at(10), { court: 'Court 1' });
    const shared = slot('m2', at(10, 30), { court: 'court 2 ' });
    const courtGroups = [['Court 1', 'Court 2']];
    expect(scheduleProblems([shared], [one], 0, { courtGroups })).toEqual([
      { kind: 'floor_overlap', matchId: 'm2', otherMatchId: 'm1' },
    ]);
    expect(scheduleProblems([shared], [one], 0)).toEqual([]);
    const same = slot('m3', at(10, 30), { court: 'Court 1' });
    expect(scheduleProblems([same], [one], 0, { courtGroups })).toEqual([
      { kind: 'court_overlap', matchId: 'm3', otherMatchId: 'm1' },
    ]);
    const after = slot('m4', at(10) + 60 * MINUTE, { court: 'Court 2' });
    expect(scheduleProblems([after], [one], 0, { courtGroups })).toEqual([]);
  });

  it('court groups refuse a court twice in one group and a group of one', () => {
    expect(TournamentCourtGroupsSchema.safeParse([['Court 1', 'Court 2']]).success).toBe(true);
    expect(TournamentCourtGroupsSchema.safeParse([['Court 1', ' court 1']]).success).toBe(false);
    expect(TournamentCourtGroupsSchema.safeParse([['Court 1']]).success).toBe(false);
  });
});

const NOW = new Date('2026-12-01T12:00:00Z');
function member(
  userId: string,
  role: TournamentEntryMemberView['role'],
  status: TournamentEntryMemberView['status'] = 'accepted',
  inviteExpiresAt: string | null = null,
): TournamentEntryMemberView {
  return { userId, displayName: userId, role, status, inviteExpiresAt };
}
function team(
  members: TournamentEntryMemberView[],
): Pick<TournamentEntryView, 'members' | 'admission'> {
  return { members, admission: 'confirmed' };
}

describe('rosters (q1383)', () => {
  const rules = { rosterMin: 3, rosterMax: 4, coachesMax: 1 };
  const future = '2026-12-02T12:00:00Z';
  const past = '2026-11-30T12:00:00Z';

  it('counts accepted members and open invitations, never a lapsed or declined one', () => {
    const members = [
      member('cap', 'captain'),
      member('p1', 'player'),
      member('p2', 'player', 'invited', future),
      member('p3', 'player', 'invited', past),
      member('p4', 'player', 'declined'),
      member('c1', 'coach'),
    ];
    expect(holdsRosterPlace(members[2]!, NOW)).toBe(true);
    expect(holdsRosterPlace(members[3]!, NOW)).toBe(false);
    expect(rosterCounts(members, NOW)).toEqual({ players: 3, coaches: 1, acceptedPlayers: 2 });
    expect(rosterProblem(rules, members, 'player', NOW)).toBeNull();
    expect(rosterProblem(rules, members, 'coach', NOW)).toBe('coaches_full');
    expect(rosterProblem(rules, [...members, member('p5', 'player')], 'player', NOW)).toBe(
      'roster_full',
    );
    expect(rosterShort(rules, members, NOW)).toBe(true);
    expect(rosterShort(rules, [...members, member('p5', 'player')], NOW)).toBe(false);
  });

  it('the captain manages, an invitee answers, a member leaves', () => {
    const entry = team([
      member('cap', 'captain'),
      member('inv', 'player', 'invited', future),
      member('late', 'coach', 'invited', past),
      member('on', 'player'),
    ]);
    expect(tournamentRosterActions(entry, 'cap', 'live', NOW)).toEqual(['manage']);
    expect(tournamentRosterActions(entry, 'inv', 'draw_locked', NOW)).toEqual([
      'accept_roster',
      'decline_roster',
    ]);
    expect(tournamentRosterActions(entry, 'late', 'live', NOW)).toEqual(['decline_roster']);
    expect(tournamentRosterActions(entry, 'on', 'registration_open', NOW)).toEqual([
      'leave_roster',
    ]);
    expect(tournamentRosterActions(entry, 'stranger', 'live', NOW)).toEqual([]);
    expect(tournamentRosterActions(entry, 'cap', 'completed', NOW)).toEqual([]);
    expect(tournamentRosterActions(entry, 'cap', 'draft', NOW)).toEqual([]);
    expect(
      tournamentRosterActions({ ...entry, admission: 'withdrawn' }, 'cap', 'live', NOW),
    ).toEqual([]);
  });
});
