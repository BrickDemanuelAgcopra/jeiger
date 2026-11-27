/**
 * Aggregate divisions — golf and bowling (`TRN-3`, `TRN-10`; TASK-247, PDD
 * §8.14 "Aggregate divisions", PRD §12 q1387–q1395).
 *
 * An `aggregate` division draws no matches (`planDivisionDraw` answers no
 * stage): every confirmed entry keeps **one card per round**, and the
 * leaderboards are computed from the cards on read by the pure contracts
 * engines (`golfLeaderboard`, `bowlingLeaderboard`, `stepladderState`). The
 * service does what the engines cannot: who may act, under which lock, from
 * which version.
 *
 * | Act | Who |
 * |---|---|
 * | the course (golf) | the organizer or a director, until a card is recorded |
 * | a round's start list (tee times, shotgun, squads and lanes) | the organizer or a director, while running |
 * | a card (scores and the handicap inputs as entered) | staff (organizer, director, scorer) or a player of the entry, while running |
 * | the stepladder seeded, a stepladder game | the organizer or a director / staff |
 * | the leaderboard | anybody (the public pages' rule) |
 *
 * **Handicaps are entered (q1356).** A card carries each player's Handicap
 * Index with its source and date, or a bowler's average with its games; the
 * engines apply the frozen ruleset's allowances to them and the view says they
 * were entered. JEIGER computes no index and no average.
 *
 * **Writes.** Every write takes the division's scorecards lock
 * (`scorecardsLockKey`) and moves its row by version (`scorecard_stale` on a
 * lost race). The first card recorded moves the tournament `draw_locked → live`.
 * Once a bowling stepladder is seeded the qualifying cards are frozen (the
 * finalists were read from them). Every act is a `tournament_audit` row.
 *
 * **Gating** mirrors scoring (`TournamentMatchService`): no `@Requires()` on
 * the routes — the organizer passes `assertMayRun` (the completion grant), a
 * director or scorer acts on their staff row with the sport's flags on in
 * their own context, and a player recording their own card is no tier's
 * capability (q543).
 */

import { Injectable } from '@nestjs/common';
import {
  GolfCourseSchema,
  TournamentRulesetSettingsSchema,
  aggregatePlaces,
  bowlingCardProblem,
  bowlingLaneList,
  bowlingLeaderboard,
  bowlingTeamFormatOf,
  golfCardProblem,
  golfCompetitionsFor,
  golfCoursePar,
  golfLeaderboard,
  golfStartList,
  isAggregateSport,
  stepladderState,
  stepladderWinner,
  teamRulesOf,
  type BowlingRuleset,
  type FlagContext,
  type GolfCourse,
  type GolfLeaderboardRow,
  type GolfLeaderboardRowView,
  type GolfRuleset,
  type StepladderGameInput,
  type StepladderView,
  type TournamentGolfCourseView,
  type TournamentLeaderboardView,
  type TournamentRulesetSettings,
  type TournamentScorecardInput,
  type TournamentScorecardView,
  type TournamentScorecardsView,
  type TournamentStartListInput,
} from '@jeiger/contracts';

import { TournamentRejectedError } from './tournament.errors.js';
import {
  TournamentStore,
  type Db,
  type DivisionRow,
  type EntryRow,
  type MemberRow,
  type TournamentRow,
} from './tournament.store.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import {
  TournamentScorecardStore,
  scorecardsLockKey,
  type ScorecardRow,
  type ScorecardStart,
  type StepladderRow,
} from './tournament-scorecard.store.js';

type StaffKind = 'organizer' | 'director' | 'scorer';

/** Tournament statuses in which cards are recorded and start lists made. */
const RUNNING: ReadonlySet<string> = new Set(['draw_locked', 'live']);
/** Statuses in which a golf course may still be set (before the tournament is over). */
const COURSE_OPEN: ReadonlySet<string> = new Set([
  'draft',
  'published',
  'registration_open',
  'registration_closed',
  'draw_locked',
  'live',
]);

const notFound = (): TournamentRejectedError =>
  new TournamentRejectedError('not_found', 'No such tournament or division.');

function assertRunning(tournament: TournamentRow): void {
  if (!RUNNING.has(tournament.status)) {
    throw new TournamentRejectedError('transition', 'The tournament is not being played.', {
      status: tournament.status,
    });
  }
}

function courseView(course: GolfCourse): TournamentGolfCourseView {
  return {
    name: course.name,
    tee: course.tee,
    courseRating: course.courseRating,
    slopeRating: course.slopeRating,
    par: golfCoursePar(course),
    holes: course.holes.map((hole) => ({ par: hole.par, strokeIndex: hole.strokeIndex })),
  };
}

/** Entries that play: confirmed, in draw-seed order (then registration). */
function playingEntries(entries: readonly EntryRow[]): EntryRow[] {
  return entries
    .filter((entry) => entry.admission === 'confirmed')
    .toSorted(
      (a, b) =>
        (a.seed ?? Number.MAX_SAFE_INTEGER) - (b.seed ?? Number.MAX_SAFE_INTEGER) ||
        a.createdAt.getTime() - b.createdAt.getTime() ||
        a.id.localeCompare(b.id),
    );
}

/** Whether an account plays on an entry (an accepted member who is not a coach). */
function playsOn(members: readonly MemberRow[], entryId: string, userId: string): boolean {
  return members.some(
    (member) =>
      member.entryId === entryId &&
      member.userId === userId &&
      member.status === 'accepted' &&
      member.role !== 'coach',
  );
}

interface Scope {
  readonly tournament: TournamentRow;
  readonly division: DivisionRow;
  readonly rules: GolfRuleset | BowlingRuleset;
}

@Injectable()
export class TournamentScorecardService {
  constructor(
    private readonly store: TournamentStore,
    private readonly cards: TournamentScorecardStore,
    private readonly gate: TournamentGate,
  ) {}

  /* --------------------------------------------------------------- course */

  /** The organizer or a director sets a golf division's tee (q1388), until a card is recorded. */
  async setCourse(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
    raw: unknown,
  ): Promise<TournamentGolfCourseView> {
    const parsed = GolfCourseSchema.safeParse(raw);
    if (!parsed.success) {
      throw new TournamentRejectedError('invalid_course', 'This course card is not well formed.', {
        issues: parsed.error.issues.map((issue) => issue.path.join('.')),
      });
    }
    const course = parsed.data;
    return this.store.transaction(async (db) => {
      // TASK-247b (q1408): a match-play knockout plays a course too (its matches' strokes).
      const { tournament, division, rules } = await this.scope(db, tournamentId, divisionId, {
        matchPlay: true,
      });
      if (rules.sport !== 'golf') {
        throw new TournamentRejectedError('not_aggregate', 'Only a golf division plays a course.');
      }
      await this.assertDirector(db, actor, tournament);
      if (!COURSE_OPEN.has(tournament.status)) {
        throw new TournamentRejectedError('transition', 'The tournament is over.', {
          status: tournament.status,
        });
      }
      if (course.holes.length !== rules.holes) {
        throw new TournamentRejectedError('invalid_course', 'The card has the wrong holes.', {
          holes: rules.holes,
        });
      }
      await this.store.advisoryLock(db, scorecardsLockKey(division.id));
      const recorded = (await this.cards.cardsOf(db, division.id)).some(
        (card) => card.recordedAt !== null,
      );
      if (recorded) {
        throw new TournamentRejectedError(
          'transition',
          'Cards are recorded against this course; it no longer changes.',
          { status: tournament.status },
        );
      }
      await this.cards.setCourse(db, division.id, course);
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'course_set',
        detail: { divisionId, name: course.name, tee: course.tee },
      });
      return courseView(course);
    });
  }

  /* ----------------------------------------------------------- start list */

  /**
   * A round's start list (q1389, q1393): golf tee times off one or two tees, or
   * a shotgun; bowling squads on lane pairs. Entries are placed in draw-seed
   * order; a card that exists keeps its scores and takes the new start.
   */
  async setStartList(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
    round: number,
    input: TournamentStartListInput,
  ): Promise<TournamentScorecardsView> {
    return this.store.transaction(async (db) => {
      const { tournament, division, rules } = await this.scope(db, tournamentId, divisionId);
      await this.assertDirector(db, actor, tournament);
      assertRunning(tournament);
      assertRound(rules, round);
      await this.store.advisoryLock(db, scorecardsLockKey(division.id));
      const entries = playingEntries(await this.store.entriesOfDivision(db, division.id));
      const ids = entries.map((entry) => entry.id);
      const starts = startsOf(rules, division, ids, input);
      await this.cards.setStarts(db, { tournamentId, divisionId: division.id, round }, starts);
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'start_list_set',
        detail: { divisionId, round, start: input.start, entries: ids.length },
      });
      return this.cardsView(db, actor, tournament, division, rules, 'organizer');
    });
  }

  /* ---------------------------------------------------------------- cards */

  /** Every card of a division, with placeholders for cards nobody has written yet. */
  async scorecards(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
  ): Promise<TournamentScorecardsView> {
    const db = this.store.pool;
    const { tournament, division, rules } = await this.scope(db, tournamentId, divisionId);
    const staff = await this.staffOf(db, actor, tournament, false);
    if (staff === null) {
      if (!(await this.gate.sportIsOn(tournament.sport, actor.flags))) throw notFound();
      const mine = await this.store.isEnteredInDivision(db, division.id, actor.userId);
      if (!mine) throw notFound();
    }
    return this.cardsView(db, actor, tournament, division, rules, staff);
  }

  /** Records a card: staff, or a player of the entry, while the tournament runs. */
  async record(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
    entryId: string,
    round: number,
    input: TournamentScorecardInput,
  ): Promise<TournamentScorecardView> {
    return this.store.transaction(async (db) => {
      const { tournament, division, rules } = await this.scope(db, tournamentId, divisionId);
      const staff = await this.staffOf(db, actor, tournament, true);
      const entry = (await this.store.entriesOfDivision(db, division.id)).find(
        (candidate) => candidate.id === entryId,
      );
      if (entry === undefined) throw notFound();
      const members = await this.store.membersOf(db, [entry.id]);
      const player =
        staff === null &&
        (await this.gate.sportIsOn(tournament.sport, actor.flags)) &&
        playsOn(members, entry.id, actor.userId);
      if (staff === null && !player) throw notFound();
      assertRunning(tournament);
      assertRound(rules, round);
      if (entry.admission !== 'confirmed') {
        throw new TournamentRejectedError('transition', 'This entry does not play.', {
          admission: entry.admission,
        });
      }
      if (input.sport !== rules.sport) {
        throw new TournamentRejectedError('invalid_scorecard', 'This card is another sport’s.', {
          problem: 'sport_mismatch',
        });
      }
      await this.store.advisoryLock(db, scorecardsLockKey(division.id));
      if (rules.sport === 'bowling' && (await this.cards.stepladderOf(db, division.id)) !== null) {
        throw new TournamentRejectedError(
          'transition',
          'The stepladder is seeded; qualifying cards no longer change.',
          { status: tournament.status },
        );
      }
      const players = playersPerCard(rules, division);
      if (rules.sport === 'golf') {
        const course = await this.cards.courseOf(db, division.id);
        if (course === null) {
          throw new TournamentRejectedError('course_required', 'Set the division’s course first.');
        }
        const problem = golfCardProblem(
          rules,
          course,
          {
            holes: input.scores,
            indexes: input.sport === 'golf' ? input.players.map((p) => p.handicapIndex) : [],
          },
          players,
          fourBallSide(rules, division),
        );
        if (problem !== null) {
          throw new TournamentRejectedError('invalid_scorecard', 'This card breaks the rules.', {
            problem,
          });
        }
      } else {
        const problem = bowlingCardProblem(
          rules,
          { games: input.scores, averages: input.players },
          players,
        );
        if (problem !== null) {
          throw new TournamentRejectedError('invalid_scorecard', 'This card breaks the rules.', {
            problem,
          });
        }
      }
      const row = await this.cards.recordCard(db, {
        tournamentId,
        divisionId: division.id,
        entryId: entry.id,
        round,
        scores: input.scores,
        handicaps: input.players,
        version: input.version,
        recordedBy: actor.userId,
      });
      if (row === null) {
        throw new TournamentRejectedError(
          'scorecard_stale',
          'This card changed since you read it; read it again.',
          { entryId, round },
        );
      }
      if (tournament.status === 'draw_locked') {
        await this.store.moveTournament(db, tournament.id, 'draw_locked', 'live');
      }
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'scorecard_recorded',
        entryId: entry.id,
        detail: { divisionId, round, version: row.version },
      });
      return cardView(row, entry.displayName, true);
    });
  }

  /* ---------------------------------------------------------- leaderboard */

  /**
   * A division's leaderboards (public, the public pages' rule: a draft, or a
   * sport switched off for the visitor, is a 404). Golf: one per competition
   * the division's cards feed; bowling: one, and the stepladder once seeded.
   */
  async leaderboard(
    tournamentId: string,
    divisionId: string,
    flags: FlagContext,
  ): Promise<TournamentLeaderboardView> {
    const db = this.store.pool;
    const { tournament, division, rules } = await this.scope(db, tournamentId, divisionId);
    if (tournament.status === 'draft') throw notFound();
    if (!(await this.gate.sportIsOn(tournament.sport, flags))) throw notFound();
    return this.leaderboardOf(db, division, rules);
  }

  /**
   * TASK-248a (q1421): an aggregate division's finishing places by entry, for a
   * circuit — the leaderboard's positions once every line has one (golf: the
   * division's first competition in the ruleset's order; bowling: the
   * stepladder's placings over its finalists once bowled, and nothing while a
   * ruleset's stepladder is not yet seeded). `null` while unfinished.
   */
  async aggregatePlacesOf(
    db: Db,
    tournament: TournamentRow,
    division: DivisionRow,
  ): Promise<ReadonlyMap<string, number> | null> {
    if (tournament.rulesetSnapshot === null) return null;
    const rules = TournamentRulesetSettingsSchema.parse(tournament.rulesetSnapshot);
    if (rules.sport !== 'golf' && rules.sport !== 'bowling') return null;
    const board = await this.leaderboardOf(db, division, rules);
    if (board.golf !== null) {
      const first = board.golf.competitions[0];
      return first === undefined ? null : aggregatePlaces({ rows: first.rows, stepladder: null });
    }
    if (board.bowling === null || rules.sport !== 'bowling') return null;
    const ladder = await this.cards.stepladderOf(db, division.id);
    if (rules.stepladderFinalists !== null && ladder === null) return null;
    const state =
      ladder === null
        ? null
        : stepladderState(
            ladder.finalists.length,
            ladder.games.map((game) => game.winner),
          );
    return aggregatePlaces({
      rows: board.bowling.rows,
      stepladder:
        ladder === null || state === null
          ? null
          : { finalists: ladder.finalists, placings: state.placings, done: state.next === null },
    });
  }

  /* ----------------------------------------------------------- stepladder */

  /**
   * Seeds a bowling division's stepladder from its complete qualifying
   * leaderboard (q1394): the top `stepladderFinalists`, each with the handicap
   * per game their card carries. A tie across the cut is refused — the
   * organizer holds a roll-off and corrects a card first.
   */
  async seedStepladder(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
  ): Promise<TournamentLeaderboardView> {
    return this.store.transaction(async (db) => {
      const { tournament, division, rules } = await this.scope(db, tournamentId, divisionId);
      await this.assertDirector(db, actor, tournament);
      assertRunning(tournament);
      if (rules.sport !== 'bowling' || rules.stepladderFinalists === null) {
        throw new TournamentRejectedError('not_aggregate', 'This division plays no stepladder.');
      }
      await this.store.advisoryLock(db, scorecardsLockKey(division.id));
      const entries = playingEntries(await this.store.entriesOfDivision(db, division.id));
      const rows = bowlingLeaderboard({
        rules,
        entryIds: entries.map((entry) => entry.id),
        cards: (await this.cards.cardsOf(db, division.id)).map(bowlingCardOf),
      });
      const finalists = rules.stepladderFinalists;
      const cut = rows[finalists - 1];
      const next = rows[finalists];
      if (rows.length < finalists || rows.some((row) => row.position === null)) {
        throw new TournamentRejectedError(
          'stepladder_not_ready',
          'Every qualifying game must be entered first.',
          { finalists, entries: rows.length },
        );
      }
      if (cut !== undefined && next !== undefined && cut.position === next.position) {
        throw new TournamentRejectedError(
          'stepladder_not_ready',
          'Two bowlers tie across the cut; settle it by a roll-off first.',
          { finalists, position: cut.position },
        );
      }
      const chosen = rows.slice(0, finalists);
      const seeded = await this.cards.insertStepladder(db, {
        divisionId: division.id,
        tournamentId,
        finalists: chosen.map((row) => row.entryId),
        handicaps: chosen.map((row) => row.handicapPerGame),
        createdBy: actor.userId,
      });
      if (seeded === null) {
        throw new TournamentRejectedError('stepladder_exists', 'The stepladder is seeded already.');
      }
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'stepladder_seeded',
        detail: { divisionId, finalists: seeded.finalists },
      });
      return this.leaderboardOf(db, division, rules);
    });
  }

  /** Records the stepladder's next game (staff): the totals, and the roll-off winner on a tie. */
  async recordStepladderGame(
    actor: TournamentActor,
    tournamentId: string,
    divisionId: string,
    input: StepladderGameInput,
  ): Promise<TournamentLeaderboardView> {
    return this.store.transaction(async (db) => {
      const { tournament, division, rules } = await this.scope(db, tournamentId, divisionId);
      const staff = await this.staffOf(db, actor, tournament, true);
      if (staff === null) throw notFound();
      assertRunning(tournament);
      await this.store.advisoryLock(db, scorecardsLockKey(division.id));
      const ladder = await this.cards.stepladderOf(db, division.id);
      if (ladder === null) {
        throw new TournamentRejectedError('stepladder_not_ready', 'Seed the stepladder first.');
      }
      const state = stepladderState(
        ladder.finalists.length,
        ladder.games.map((game) => game.winner),
      );
      if (state.next === null) {
        throw new TournamentRejectedError('transition', 'The stepladder is decided.', {
          status: tournament.status,
        });
      }
      const handicap = {
        a: ladder.handicaps[state.next.a - 1] ?? 0,
        b: ladder.handicaps[state.next.b - 1] ?? 0,
      };
      const game = { a: input.a, b: input.b, winner: input.winner };
      const winner = stepladderWinner(game, handicap);
      if (winner === null) {
        throw new TournamentRejectedError(
          'invalid_stepladder_game',
          'Equal totals need the roll-off’s winner; a named winner must have the higher total.',
          { totals: { a: input.a + handicap.a, b: input.b + handicap.b } },
        );
      }
      const moved = await this.cards.appendStepladderGame(db, division.id, input.version, {
        ...game,
        winner,
      });
      if (moved === null) {
        throw new TournamentRejectedError(
          'scorecard_stale',
          'The stepladder changed since you read it; read it again.',
        );
      }
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'stepladder_game_recorded',
        detail: { divisionId, step: state.next.step, a: input.a, b: input.b, winner },
      });
      return this.leaderboardOf(db, division, rules);
    });
  }

  /* -------------------------------------------------------------- helpers */

  /**
   * The tournament, the aggregate division and its rules. A write serialises on
   * the division's scorecards lock, not the tournament row (the `live` move is
   * a conditional update, so a racing second is a no-op).
   */
  private async scope(
    db: Db,
    tournamentId: string,
    divisionId: string,
    options: { readonly matchPlay?: boolean } = {},
  ): Promise<Scope> {
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || !isAggregateSport(tournament.sport)) throw notFound();
    const division = await this.store.divisionById(db, tournamentId, divisionId);
    if (division === null || division.status === 'cancelled') throw notFound();
    const matchPlay = tournament.sport === 'golf' && division.format === 'single_elimination';
    if (division.format !== 'aggregate' && !(options.matchPlay === true && matchPlay)) {
      throw new TournamentRejectedError('not_aggregate', 'This division plays matches.');
    }
    const rules = await this.rulesOf(db, tournament);
    if (rules.sport !== 'golf' && rules.sport !== 'bowling') throw notFound();
    return { tournament, division, rules };
  }

  /** The frozen snapshot once published; a draft's own ruleset row before. */
  private async rulesOf(db: Db, tournament: TournamentRow): Promise<TournamentRulesetSettings> {
    if (tournament.rulesetSnapshot !== null) {
      return TournamentRulesetSettingsSchema.parse(tournament.rulesetSnapshot);
    }
    const ruleset = await this.store.rulesetById(db, tournament.rulesetId);
    if (ruleset === null) throw notFound();
    return TournamentRulesetSettingsSchema.parse(ruleset.settings);
  }

  /**
   * The actor's staff standing (`TournamentMatchService.staffOf`'s rule): the
   * organizer (a write asks the run gate), or a director or scorer with the
   * sport's flags on in their own context; `null` otherwise.
   */
  private async staffOf(
    db: Db,
    actor: TournamentActor,
    tournament: TournamentRow,
    write: boolean,
  ): Promise<StaffKind | null> {
    if (tournament.organizerUserId === actor.userId) {
      if (write) {
        await this.gate.assertMayRun(actor, tournament);
        return 'organizer';
      }
      return (await this.gate.sportIsOn(tournament.sport, actor.flags)) ? 'organizer' : null;
    }
    const row = (await this.store.staffOf(db, tournament.id)).find(
      (staff) => staff.userId === actor.userId,
    );
    if (row === undefined || (row.role !== 'director' && row.role !== 'scorer')) return null;
    return (await this.gate.sportIsOn(tournament.sport, actor.flags)) ? row.role : null;
  }

  private async assertDirector(
    db: Db,
    actor: TournamentActor,
    tournament: TournamentRow,
  ): Promise<void> {
    const staff = await this.staffOf(db, actor, tournament, true);
    if (staff !== 'organizer' && staff !== 'director') throw notFound();
  }

  private async cardsView(
    db: Db,
    actor: TournamentActor,
    tournament: TournamentRow,
    division: DivisionRow,
    rules: GolfRuleset | BowlingRuleset,
    staff: StaffKind | null,
  ): Promise<TournamentScorecardsView> {
    const entries = playingEntries(await this.store.entriesOfDivision(db, division.id));
    const [rows, members] = await Promise.all([
      this.cards.cardsOf(db, division.id),
      this.store.membersOf(
        db,
        entries.map((entry) => entry.id),
      ),
    ]);
    const running = RUNNING.has(tournament.status);
    const cards: TournamentScorecardView[] = [];
    for (let round = 1; round <= rules.rounds; round += 1) {
      for (const entry of entries) {
        const row = rows.find((card) => card.entryId === entry.id && card.round === round);
        const may = running && (staff !== null || playsOn(members, entry.id, actor.userId));
        cards.push(
          row === undefined
            ? emptyCardView(entry, round, may)
            : cardView(row, entry.displayName, may),
        );
      }
    }
    return {
      divisionId: division.id,
      sport: rules.sport,
      rounds: rules.rounds,
      slots: rules.sport === 'golf' ? rules.holes : rules.gamesPerRound,
      players: playersPerCard(rules, division),
      cards,
      // TASK-247b (q1411): omitted unless the team's members bowl their own series.
      ...(summedTeam(rules, division) ? { teamFormat: 'summed' as const } : {}),
      // TASK-247c (q1415): omitted unless each card is a four-ball side's.
      ...(fourBallSide(rules, division) ? { fourBall: true as const } : {}),
    };
  }

  private async leaderboardOf(
    db: Db,
    division: DivisionRow,
    rules: GolfRuleset | BowlingRuleset,
  ): Promise<TournamentLeaderboardView> {
    const entries = playingEntries(await this.store.entriesOfDivision(db, division.id));
    const names = new Map(entries.map((entry) => [entry.id, entry.displayName] as const));
    const nameOf = (id: string): string => names.get(id) ?? 'Former player';
    const entryIds = entries.map((entry) => entry.id);
    const rows = await this.cards.cardsOf(db, division.id);
    if (rules.sport === 'golf') {
      const course = await this.cards.courseOf(db, division.id);
      const cards = rows.map((row) => ({
        entryId: row.entryId,
        round: row.round,
        holes: row.scores,
        indexes: row.golfPlayers.map((player) => player.handicapIndex),
      }));
      return {
        divisionId: division.id,
        sport: 'golf',
        golf: {
          course: course === null ? null : courseView(course),
          competitions:
            course === null
              ? []
              : golfCompetitionsFor(rules, golfCardKind(division)).map((competition) => {
                  const board = golfLeaderboard({ rules, course, competition, entryIds, cards });
                  return {
                    competition,
                    lowerIsBetter: board.lowerIsBetter,
                    allowancePercent: board.allowancePercent,
                    rows: board.rows.map((row) => golfRowView(row, nameOf(row.entryId))),
                  };
                }),
        },
        bowling: null,
      };
    }
    const ladder = await this.cards.stepladderOf(db, division.id);
    return {
      divisionId: division.id,
      sport: 'bowling',
      golf: null,
      bowling: {
        scoring: rules.scoring,
        rows: bowlingLeaderboard({ rules, entryIds, cards: rows.map(bowlingCardOf) }).map((row) =>
          Object.assign({ displayName: nameOf(row.entryId) }, row),
        ),
        stepladder: ladder === null ? null : stepladderView(ladder, nameOf),
        ...(summedTeam(rules, division) ? { teamFormat: 'summed' as const } : {}),
      },
    };
  }
}

/**
 * TASK-247c (q1415): a golf stroke-play division of four-ball sides — each card
 * holds both partners' holes, partner by partner.
 */
function fourBallSide(rules: GolfRuleset | BowlingRuleset, division: DivisionRow): boolean {
  return (
    rules.sport === 'golf' && division.format === 'aggregate' && division.entryKind === 'doubles'
  );
}

/** Which of a golf ruleset's competitions a division's cards feed (TASK-247c: four-ball sides too). */
function golfCardKind(division: DivisionRow): 'singles' | 'doubles' | 'team' {
  if (division.entryKind === 'team') return 'team';
  return division.entryKind === 'doubles' ? 'doubles' : 'singles';
}

/** TASK-247b (q1411): a bowling team division whose members each bowl a series, summed. */
function summedTeam(rules: GolfRuleset | BowlingRuleset, division: DivisionRow): boolean {
  return (
    rules.sport === 'bowling' &&
    division.entryKind === 'team' &&
    bowlingTeamFormatOf(rules) === 'summed'
  );
}

/* ------------------------------------------------------------- pure helpers */

function refuse(problem: string): TournamentRejectedError {
  return new TournamentRejectedError('start_list_invalid', 'This start list cannot be made.', {
    problem,
  });
}

/** A golf leaderboard row on the wire: the engine's numbers and the entry's name. */
function golfRowView(row: GolfLeaderboardRow, displayName: string): GolfLeaderboardRowView {
  return {
    entryId: row.entryId,
    displayName,
    position: row.position,
    total: row.total,
    toPar: row.toPar,
    rounds: row.rounds.map((line) => ({
      round: line.round,
      thru: line.thru,
      gross: line.gross,
      playingHandicap: line.playingHandicap,
      value: line.value,
    })),
    countback: row.countback,
  };
}

function assertRound(rules: GolfRuleset | BowlingRuleset, round: number): void {
  if (!Number.isInteger(round) || round < 1 || round > rules.rounds) {
    throw new TournamentRejectedError('not_found', 'No such round.', { rounds: rules.rounds });
  }
}

/** Players on one card: one, a four-ball side's two (TASK-247c), or the whole scramble / Baker team. */
function playersPerCard(rules: GolfRuleset | BowlingRuleset, division: DivisionRow): number {
  if (fourBallSide(rules, division)) return 2;
  if (division.entryKind !== 'team') return 1;
  return teamRulesOf(rules)?.rosterMin ?? division.teamSize;
}

function startsOf(
  rules: GolfRuleset | BowlingRuleset,
  division: DivisionRow,
  ids: readonly string[],
  input: TournamentStartListInput,
): ScorecardStart[] {
  if (rules.sport === 'bowling') {
    if (input.start !== 'lanes') throw refuse('start_not_offered');
    return bowlingLaneList(ids, rules.perPair, {
      firstSquadAt: new Date(input.firstSquadAt),
      squadMinutes: input.squadMinutes,
      firstLane: input.firstLane,
      pairs: input.pairs,
    }).map((slot) => ({
      entryId: slot.entryId,
      startsAt: slot.startsAt,
      startHole: null,
      group: null,
      squad: slot.squad,
      lane: slot.lane,
    }));
  }
  if (input.start === 'lanes' || !rules.startTypes.includes(input.start)) {
    throw refuse('start_not_offered');
  }
  // A scramble team or a four-ball side (TASK-247c) fills its players' places in a
  // group; individual players go `groupSize` to a group.
  const perGroup =
    division.entryKind === 'team' || fourBallSide(rules, division)
      ? Math.max(1, Math.floor(rules.groupSize / playersPerCard(rules, division)))
      : rules.groupSize;
  const planned = golfStartList(
    ids,
    perGroup,
    rules.holes,
    input.start === 'tee_times'
      ? {
          start: 'tee_times',
          firstTeeAt: new Date(input.firstTeeAt),
          intervalMinutes: input.intervalMinutes ?? rules.teeIntervalMinutes,
          tees: input.tees.filter((tee) => tee <= rules.holes),
        }
      : { start: 'shotgun', at: new Date(input.at), groupsPerHole: input.groupsPerHole },
  );
  if (!planned.ok) throw refuse(planned.problem);
  return planned.slots.map((slot) => ({
    entryId: slot.entryId,
    startsAt: slot.startsAt,
    startHole: slot.startHole,
    group: slot.group,
    squad: null,
    lane: null,
  }));
}

function bowlingCardOf(row: ScorecardRow): {
  readonly entryId: string;
  readonly round: number;
  readonly games: readonly (number | null)[];
  readonly averages: readonly { readonly average: number | null; readonly games: number }[];
} {
  return {
    entryId: row.entryId,
    round: row.round,
    games: row.scores,
    averages: row.bowlingPlayers.map((player) => ({
      average: player.average,
      games: player.averageGames,
    })),
  };
}

function cardView(
  row: ScorecardRow,
  displayName: string,
  canRecord: boolean,
): TournamentScorecardView {
  return {
    id: row.id,
    entryId: row.entryId,
    displayName,
    round: row.round,
    startsAt: row.startsAt?.toISOString() ?? null,
    startHole: row.startHole,
    group: row.group,
    squad: row.squad,
    lane: row.lane,
    scores: [...row.scores],
    golfPlayers: row.golfPlayers.map((player) => ({ ...player })),
    bowlingPlayers: row.bowlingPlayers.map((player) => ({ ...player })),
    version: row.version,
    recordedAt: row.recordedAt?.toISOString() ?? null,
    canRecord,
  };
}

function emptyCardView(
  entry: EntryRow,
  round: number,
  canRecord: boolean,
): TournamentScorecardView {
  return {
    id: null,
    entryId: entry.id,
    displayName: entry.displayName,
    round,
    startsAt: null,
    startHole: null,
    group: null,
    squad: null,
    lane: null,
    scores: [],
    golfPlayers: [],
    bowlingPlayers: [],
    version: 0,
    recordedAt: null,
    canRecord,
  };
}

function stepladderView(ladder: StepladderRow, nameOf: (id: string) => string): StepladderView {
  const n = ladder.finalists.length;
  const state = stepladderState(
    n,
    ladder.games.map((game) => game.winner),
  );
  let holder = n;
  const games = ladder.games.map((game, index) => {
    const step = index + 1;
    const higher = n - step;
    const view = { step, a: holder, b: higher, aPins: game.a, bPins: game.b, winner: game.winner };
    holder = game.winner === 'a' ? holder : higher;
    return view;
  });
  return {
    finalists: ladder.finalists.map((entryId, index) => ({
      seed: index + 1,
      entryId,
      displayName: nameOf(entryId),
      handicap: ladder.handicaps[index] ?? 0,
    })),
    games,
    next: state.next,
    champion: state.champion,
    version: ladder.version,
  };
}
