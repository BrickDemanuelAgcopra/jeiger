/**
 * Scoring, confirmation, disputes, rulings, corrections, advancement, standings
 * and courts (`TRN-6`, `TRN-7`, `TRN-8`; TASK-244d, PDD §8.14 "Scoring", PRD §12
 * q1370).
 *
 * **Who acts.** A player is an accepted member of an entry in the match; staff
 * is the organizer (asked `TournamentGate.assertMayRun`, so the completion grant
 * covers a lapsed plan) or a `tournament_staff` director or scorer (asked the
 * tournaments flags in their own context — they hold no plan). Reporting is a
 * player's or staff's; confirming and disputing are the **other** side's (either
 * side's when staff reported); ruling, correcting and courts are the organizer's
 * or a director's; calling and starting are any staff's. Anybody else gets the
 * 404 a missing match gets.
 *
 * **Every write** runs under the division's advisory lock (`matchesLockKey`) so
 * two results finishing the last pool matches at once cannot both miss seeding
 * the knockout, reads the match `FOR UPDATE`, asks the contracts machine
 * (`canTransition(TOURNAMENT_MATCH_TRANSITIONS, …)`) and moves the row with a
 * conditional `UPDATE` on its status and `version`; every act appends a
 * `tournament_results` row and every director act a `tournament_audit` row.
 *
 * **A score is accepted only when the sport validator passes against the
 * frozen `ruleset_snapshot`** (`validateMatchReport`), the final with the
 * final's games. A report waits for the other side until
 * `tournament.score_confirm_hours`; then it confirms itself — by a delayed
 * BullMQ job keyed on the match and the result row, by the sweep, or by the
 * first read or answer that finds it overdue (deadlines are settled by being
 * touched; no job is the guarantee).
 *
 * **Advancement is planned, never incremented** (`planSeats`): after anything
 * becomes final, every bracket match's entries are recomputed from its sources
 * and the matches that have not started are re-seated; a disputed result holds
 * every match that depends on it by not being final, and the knockout is seeded
 * from pool places only once every pool match is final. A **correction** whose
 * change would reach a match that has already started is recorded, flags the
 * match `ruling_required_at`, changes nothing else and answers 409
 * `ruling_required` (after the commit) naming the matches; a director then
 * upholds it (the started matches stand as played) or rejects it — never an
 * automatic re-draw (q1370). TASK-245a (q1375): a double elimination's
 * conditional grand-final reset is part of the plan — **voided** (its entries
 * cleared) while unstarted once the winners' champion takes the first grand
 * final, and **re-opened** from `void` when a correction hands that final to the
 * losers' champion; a reset already started is a seat change like any other,
 * so a correction that would void it asks for a ruling.
 *
 * **Courts and times** are checked against every other scheduled match of the
 * tournament, across divisions, under the tournament's schedule lock
 * (`scheduleProblems`): no player twice at once, `tournament.min_rest_minutes`
 * between a player's matches, no court double-booked, no match before one it
 * needs. A match is `scheduled` only with both entries, a court and a time.
 * TASK-246 (q1384, q1385): the constraint scheduler adds a coach in two
 * matches at once, an entry over the snapshot's `maxMatchesPerDay` in one day
 * of the tournament's zone, two courts of one shared floor (`court_groups`) in
 * use at once, and **work teams** — a match may name the entry that works
 * (referees) it, which then never plays or works another match at that time.
 * Rest is the snapshot's `minRestMinutes`, or `tournament.min_rest_minutes`.
 * TASK-248b (q1420, q1426): a rotating-partner game's partners count as its
 * players (overlap, rest, commitments); and a match of a circuit stop that
 * names a week of its circuit's venue league is held to the courts and window
 * that week's accepted booking holds (`VENUE_LEAGUE_FACTS.weekOf`,
 * `leagueWeekProblems`) — refused `league_week_conflict` off them, and
 * `league_week_unavailable` while the week is not booked or the port is absent.
 *
 * Notices are decided inside the transaction and sent after the commit
 * (`TournamentNotifier`); a refusal raised after something was recorded is
 * returned and thrown after the commit, so the record stands.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  RotatingStageSettingsSchema,
  SwissStageSettingsSchema,
  TOURNAMENT_MATCH_TRANSITIONS,
  TOURNAMENT_MATCH_UNSTARTED,
  TournamentRulesetSettingsSchema,
  canTransition,
  entriesOfMatches,
  feederMatchIds,
  isFinalMatch,
  leagueWeekProblems,
  planSeats,
  poolResultsOf,
  rankPool,
  scheduleProblems,
  scheduleRulesOf,
  seatChanges,
  standingExplanation,
  standingGamesFor,
  teamTieRubbersOf,
  tiebreakOrderOf,
  validateMatchReport,
  type FlagContext,
  type GameScore,
  type LeagueWeekBooking,
  type LeagueWeekProblem,
  type MatchOutcome,
  type MatchReport,
  type MatchSide,
  type ScheduleSlot,
  type TournamentCourtGroups,
  type TournamentCourtGroupsView,
  type TournamentMatchDetailView,
  type TournamentMatchStatus,
  type TournamentMatchViewer,
  type TournamentPoolStandingsView,
  type TournamentRulesetSettings,
  type TournamentStandingsView,
} from '@jeiger/contracts';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';
import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import {
  VENUE_LEAGUE_FACTS,
  type VenueLeagueFactsPort,
  type VenueLeagueWeekFact,
} from '../restaurant/venue-league-facts.port.js';
import { TournamentRejectedError } from './tournament.errors.js';
import {
  TournamentStore,
  type Db,
  type DivisionRow,
  type EntryRow,
  type MemberRow,
  type TournamentRow,
} from './tournament.store.js';
import { TournamentCircuitStore } from './tournament-circuit.store.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import {
  TournamentMatchStore,
  matchesLockKey,
  scheduleLockKey,
  type MatchPartnerRow,
  type ResultRow,
  type ScoredMatchRow,
} from './tournament-match.store.js';
import {
  TournamentNotifier,
  type FinalHow,
  type TournamentNotice,
} from './tournament-notifier.service.js';
import {
  TOURNAMENT_QUEUE,
  TOURNAMENT_SCORE_CONFIRM_JOB,
  scoreConfirmJobKey,
  type TournamentScoreConfirmJob,
} from './tournament-queue.js';

const HOUR_MS = 3_600_000;

/** Tournament statuses in which matches are played, scored and scheduled. */
const RUNNING = new Set(['draw_locked', 'live']);

export type TournamentStaffKind = 'organizer' | 'director' | 'scorer';

/** Who the actor is to one match. */
interface Access {
  readonly staff: TournamentStaffKind | null;
  readonly side: MatchSide | null;
}

interface MatchContext {
  readonly tournament: TournamentRow;
  readonly division: DivisionRow;
  readonly match: ScoredMatchRow;
  readonly access: Access;
}

/** TASK-247b: what a golf match card's (TASK-245b: a tie's) writer and reader know of the match. */
export interface MatchCardScope {
  readonly tournament: TournamentRow;
  readonly division: DivisionRow;
  readonly match: ScoredMatchRow;
  readonly staff: TournamentStaffKind | null;
  readonly side: MatchSide | null;
  /** Whether a card may be written now: running, both sides known, not yet reported. */
  readonly writable: boolean;
}

/** What a card write decided: its answer, and the result to report when the card decided one. */
export interface MatchCardWrite<T> {
  readonly value: T;
  readonly report: MatchReport | null;
}

function cardScopeOf(context: MatchContext): MatchCardScope {
  const { tournament, division, match, access } = context;
  return {
    tournament,
    division,
    match,
    staff: access.staff,
    side: access.side,
    writable:
      RUNNING.has(tournament.status) &&
      match.entryA !== null &&
      match.entryB !== null &&
      (access.staff !== null || access.side !== null) &&
      canTransition(TOURNAMENT_MATCH_TRANSITIONS, match.status, 'awaiting_confirmation'),
  };
}

/** What a transaction decided: its answer, and what happens after the commit. */
interface Outcome<T> {
  readonly value: T;
  readonly notices: readonly TournamentNotice[];
  /** A refusal decided after something was recorded: thrown after the commit. */
  readonly refusal?: TournamentRejectedError;
  readonly confirmJob?: TournamentScoreConfirmJob & { readonly at: Date };
}

/** A result as a match stands on it. */
interface Scored {
  readonly games: readonly GameScore[];
  readonly outcome: MatchOutcome;
  readonly winnerSide: MatchSide;
}

/** One court/time assignment; `null` clears it. */
export interface ScheduleItem {
  readonly matchId: string;
  readonly courtLabel: string | null;
  readonly scheduledAt: Date | null;
  /** TASK-246 (q1385): the work team; `null` clears it, absent keeps the stored one. */
  readonly workEntryId?: string | null;
}

/** Admission states in which an entry stands in its division and may work a match. */
const WORK_ADMISSIONS: ReadonlySet<EntryRow['admission']> = new Set([
  'confirmed',
  'pending_payment',
]);

/** The work team a schedule item leaves on a match: its own when named, the stored one when not. */
function workOf(row: ScoredMatchRow, item?: ScheduleItem): string | null {
  return item?.workEntryId === undefined ? row.workEntryId : item.workEntryId;
}

/** The local calendar day of an instant in an IANA zone, `YYYY-MM-DD` (q1384). */
export function localDayOf(timezone: string): (ms: number) => string {
  const format = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return (ms) => format.format(new Date(ms));
}

const notFound = (): TournamentRejectedError =>
  new TournamentRejectedError('not_found', 'No such match.');

function transitionRefusal(
  status: TournamentMatchStatus,
  matchId: string,
): TournamentRejectedError {
  return new TournamentRejectedError('transition', 'The match cannot do that now.', {
    status,
    matchId,
  });
}

function assertMove(match: ScoredMatchRow, to: TournamentMatchStatus): void {
  if (!canTransition(TOURNAMENT_MATCH_TRANSITIONS, match.status, to)) {
    throw transitionRefusal(match.status, match.id);
  }
}

function assertRunning(tournament: TournamentRow): void {
  if (!RUNNING.has(tournament.status)) {
    throw new TournamentRejectedError('transition', 'The tournament is not being played.', {
      status: tournament.status,
    });
  }
}

function rulesOf(tournament: TournamentRow): TournamentRulesetSettings {
  return TournamentRulesetSettingsSchema.parse(tournament.rulesetSnapshot);
}

function entryOfSide(match: ScoredMatchRow, side: MatchSide): string | null {
  return side === 'a' ? match.entryA : match.entryB;
}

/**
 * The side an account plays on: an accepted member of that side's entry. A
 * coach (TASK-246, q1383) is no side: a coach may hold both teams of a match.
 */
export function sideOf(
  match: Pick<ScoredMatchRow, 'entryA' | 'entryB'>,
  members: readonly MemberRow[],
  userId: string,
  partners: readonly Pick<MatchPartnerRow, 'side' | 'entryId'>[] = [],
): MatchSide | null {
  const on = (entryId: string | null): boolean =>
    entryId !== null &&
    members.some(
      (member) =>
        member.entryId === entryId &&
        member.userId === userId &&
        member.status === 'accepted' &&
        member.role !== 'coach',
    );
  // TASK-248a (q1420): a rotating-partner game's second player plays on the side too.
  const partnerOn = (side: MatchSide): boolean =>
    partners.some((partner) => partner.side === side && on(partner.entryId));
  if (on(match.entryA) || partnerOn('a')) return 'a';
  if (on(match.entryB) || partnerOn('b')) return 'b';
  return null;
}

/** TASK-248a: every entry that plays a match — its two entries and any partners. */
function playingEntryIds(
  rows: readonly Pick<ScoredMatchRow, 'entryA' | 'entryB'>[],
  partners: readonly MatchPartnerRow[],
): string[] {
  return [
    ...new Set([
      ...rows.flatMap((row) => [row.entryA, row.entryB]),
      ...partners.map((partner) => partner.entryId),
    ]),
  ].filter((id): id is string => id !== null);
}

/** What the viewer may do with a match now (drawn by the clients, enforced by the service). */
export function viewerOf(
  match: ScoredMatchRow,
  access: Access,
  running: boolean,
): TournamentMatchViewer {
  const director = access.staff === 'organizer' || access.staff === 'director';
  const ready = match.entryA !== null && match.entryB !== null;
  const answering =
    running &&
    access.side !== null &&
    match.status === 'awaiting_confirmation' &&
    access.side !== match.reportedBySide;
  return {
    side: access.side,
    staffRole: access.staff,
    canReport:
      running &&
      ready &&
      (access.side !== null || access.staff !== null) &&
      canTransition(TOURNAMENT_MATCH_TRANSITIONS, match.status, 'awaiting_confirmation'),
    canConfirm: answering,
    canDispute: answering,
    canRule:
      running &&
      director &&
      (match.status === 'awaiting_confirmation' ||
        match.status === 'disputed' ||
        (match.status === 'final' && match.rulingRequiredAt !== null)),
    canCorrect: running && director && match.status === 'final' && match.rulingRequiredAt === null,
    canSchedule: running && director && TOURNAMENT_MATCH_UNSTARTED.has(match.status),
    canCall: running && access.staff !== null && match.status === 'scheduled',
    canStart: running && access.staff !== null && match.status === 'called',
  };
}

function resultView(row: ResultRow): TournamentMatchDetailView['latestResult'] {
  return {
    id: row.id,
    kind: row.kind,
    outcome: row.outcome,
    games: row.games.map((game) => ({ a: game.a, b: game.b })),
    winnerSide: row.winnerSide,
    reason: row.reason,
    createdAt: row.createdAt.toISOString(),
  };
}

@Injectable()
export class TournamentMatchService {
  private readonly logger = new Logger(TournamentMatchService.name);

  constructor(
    private readonly store: TournamentStore,
    private readonly matches: TournamentMatchStore,
    private readonly gate: TournamentGate,
    private readonly config: ConfigStore,
    private readonly notifier: TournamentNotifier,
    @Optional() @Inject(QueueService) private readonly queues: QueueService | null = null,
    // TASK-248b (q1426): a circuit stop's league week, read through the restaurant module's port.
    @Optional() private readonly circuits: TournamentCircuitStore | null = null,
    @Optional()
    @Inject(VENUE_LEAGUE_FACTS)
    private readonly leagues: VenueLeagueFactsPort | null = null,
    // TASK-248d (q1453): `tournament.match.final`, announced after the commit.
    @Optional() private readonly events: EventBusPublisher | null = null,
  ) {}

  /* ------------------------------------------------------------- scoring */

  /** A player or staff reports a score; the other side is asked to confirm it. */
  async report(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    report: MatchReport,
    now = new Date(),
  ): Promise<TournamentMatchDetailView> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      return this.reportIn(db, actor, context, report, now);
    });
  }

  /**
   * TASK-248 (q1402): a score queued offline. Under the match's write lock,
   * `decide` compares the queued item with the match as it stands and records
   * what became of it; only when it answers `true` is the score reported, in
   * the same transaction — so a refusal (an illegal score) records nothing and
   * a conflict never moves the match.
   */
  async reportOffline(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    report: MatchReport,
    decide: (db: Db, match: ScoredMatchRow) => Promise<boolean>,
    now = new Date(),
  ): Promise<TournamentMatchDetailView> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      if (!(await decide(db, context.match))) {
        return { value: await this.detail(db, context), notices: [] };
      }
      return this.reportIn(db, actor, context, report, now);
    });
  }

  /**
   * TASK-247b (q1408): a golf match-play card is written under the match's write
   * lock (the division's `matchesLockKey`, then the match `FOR UPDATE`), and when
   * `write` answers the result the card decided, it is reported through the
   * normal path in the same transaction — so a card and a report never
   * interleave, and the other side confirms a card's result as any other.
   */
  async writeMatchCard<T>(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    write: (db: Db, scope: MatchCardScope) => Promise<MatchCardWrite<T>>,
    now = new Date(),
  ): Promise<T> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      assertRunning(context.tournament);
      this.assertReady(context.match);
      if (
        !canTransition(TOURNAMENT_MATCH_TRANSITIONS, context.match.status, 'awaiting_confirmation')
      ) {
        throw transitionRefusal(context.match.status, context.match.id);
      }
      const written = await write(db, cardScopeOf(context));
      if (written.report === null) return { value: written.value, notices: [] };
      const reported = await this.reportIn(db, actor, context, written.report, now);
      return { ...reported, value: written.value };
    });
  }

  /** TASK-247b: the match and who the actor is to it, for reading its golf card. */
  async readMatchCard(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
  ): Promise<MatchCardScope> {
    const db = this.store.pool;
    return cardScopeOf(await this.scope(db, actor, tournamentId, matchId, false));
  }

  /** The report's body, inside the caller's transaction and under its locks. */
  private async reportIn(
    db: Db,
    actor: TournamentActor,
    context: MatchContext,
    report: MatchReport,
    now: Date,
  ): Promise<Outcome<TournamentMatchDetailView>> {
    const { tournament, match } = context;
    const tournamentId = tournament.id;
    const matchId = match.id;
    assertRunning(tournament);
    this.assertReady(match);
    assertMove(match, 'awaiting_confirmation');
    const scored = await this.verdict(db, tournament, match, report);
    const hours = await this.config.get('tournament.score_confirm_hours');
    const due = new Date(now.getTime() + hours * HOUR_MS);
    const result = await this.matches.insertResult(db, {
      matchId,
      kind: 'reported',
      games: scored.games,
      outcome: scored.outcome,
      winnerSide: scored.winnerSide,
      reason: null,
      actorUserId: actor.userId,
    });
    const moved = await this.matches.updateMatch(
      db,
      matchId,
      { from: [match.status], version: match.version },
      {
        status: 'awaiting_confirmation',
        winnerSide: scored.winnerSide,
        outcome: scored.outcome,
        games: scored.games,
        // A staff report (no side of their own) may be answered by either side.
        reportedBySide: context.access.side,
        confirmDueAt: due,
      },
    );
    if (moved === null) throw transitionRefusal(match.status, matchId);
    await this.goLive(db, tournament);
    return {
      value: await this.detail(db, { ...context, match: moved }),
      notices: [{ kind: 'result_to_confirm', tournamentId, matchId, resultId: result.id }],
      confirmJob: { tournamentId, matchId, resultId: result.id, at: due },
    };
  }

  /** The other side agrees: the result is final and the bracket advances. */
  async confirm(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    now = new Date(),
  ): Promise<TournamentMatchDetailView> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      const { tournament, match, access } = context;
      assertRunning(tournament);
      this.assertAnswering(match, access);
      const done = await this.finalize(db, context, {
        kind: 'confirmed',
        actorUserId: actor.userId,
        reason: null,
        how: 'confirmed',
        now,
      });
      return { value: await this.detail(db, { ...context, match: done.match }), ...done };
    });
  }

  /**
   * The other side disagrees: the match waits for a director, and every match
   * that depends on it stays unassigned. A dispute that arrives after the
   * report confirmed itself settles that first and is refused.
   */
  async dispute(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    reason: string,
    now = new Date(),
  ): Promise<TournamentMatchDetailView> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      const { tournament, match, access } = context;
      assertRunning(tournament);
      this.assertAnswering(match, access);
      if (match.confirmDueAt !== null && match.confirmDueAt.getTime() <= now.getTime()) {
        const done = await this.finalize(db, context, {
          kind: 'confirmed',
          actorUserId: null,
          reason: null,
          how: 'auto_confirmed',
          now,
        });
        return {
          value: await this.detail(db, { ...context, match: done.match }),
          notices: done.notices,
          refusal: new TournamentRejectedError(
            'confirm_window_closed',
            'The reported score confirmed itself before the dispute.',
            { matchId, confirmDueAt: match.confirmDueAt.toISOString() },
          ),
        };
      }
      const scored = this.standing(match);
      const result = await this.matches.insertResult(db, {
        matchId,
        kind: 'disputed',
        games: scored.games,
        outcome: scored.outcome,
        winnerSide: scored.winnerSide,
        reason,
        actorUserId: actor.userId,
      });
      assertMove(match, 'disputed');
      const moved = await this.matches.updateMatch(
        db,
        matchId,
        { from: ['awaiting_confirmation'], version: match.version },
        { status: 'disputed', confirmDueAt: null },
      );
      if (moved === null) throw transitionRefusal(match.status, matchId);
      return {
        value: await this.detail(db, { ...context, match: moved }),
        notices: [{ kind: 'result_disputed', tournamentId, matchId, resultId: result.id, reason }],
      };
    });
  }

  /** A director decides a reported or disputed match's result (validated like a report). */
  async rule(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    report: MatchReport,
    reason: string,
    now = new Date(),
  ): Promise<TournamentMatchDetailView> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      const { tournament, match } = context;
      this.assertDirector(context);
      assertRunning(tournament);
      if (match.status !== 'awaiting_confirmation' && match.status !== 'disputed') {
        throw transitionRefusal(match.status, matchId);
      }
      const scored = await this.verdict(db, tournament, match, report);
      const done = await this.finalize(db, context, {
        kind: 'ruled',
        actorUserId: actor.userId,
        reason,
        how: 'ruled',
        now,
        scored,
      });
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'result_ruled',
        reason,
        detail: { matchId, resultId: done.resultId, decision: 'result' },
      });
      return { value: await this.detail(db, { ...context, match: done.match }), ...done };
    });
  }

  /**
   * A director corrects a final result, naming the reason. When the change
   * would reach a match that has already started (a later round, or a
   * knockout seeded from pool places), the correction is recorded and the
   * match flagged, nothing advances, and the answer is 409 `ruling_required`
   * naming those matches; otherwise the matches that have not started are
   * re-seated at once.
   */
  async correct(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    report: MatchReport,
    reason: string,
    now = new Date(),
  ): Promise<TournamentMatchDetailView> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      const { tournament, division, match } = context;
      this.assertDirector(context);
      assertRunning(tournament);
      if (match.status !== 'final' || match.rulingRequiredAt !== null) {
        throw transitionRefusal(match.status, matchId);
      }
      const scored = await this.verdict(db, tournament, match, report);
      const affected = await this.startedImpact(db, tournament, division, match, scored);
      const result = await this.matches.insertResult(db, {
        matchId,
        kind: 'corrected',
        games: scored.games,
        outcome: scored.outcome,
        winnerSide: scored.winnerSide,
        reason,
        actorUserId: actor.userId,
      });
      if (affected.length > 0) {
        const held = await this.matches.updateMatch(
          db,
          matchId,
          { from: ['final'], version: match.version },
          { rulingRequiredAt: now },
        );
        if (held === null) throw transitionRefusal(match.status, matchId);
        await this.store.insertAudit(db, {
          tournamentId,
          actorUserId: actor.userId,
          action: 'result_corrected',
          reason,
          detail: { matchId, resultId: result.id, held: true, affectedMatchIds: affected },
        });
        return {
          value: await this.detail(db, { ...context, match: held }),
          notices: [
            { kind: 'result_disputed', tournamentId, matchId, resultId: result.id, reason },
          ],
          refusal: new TournamentRejectedError(
            'ruling_required',
            'The correction is recorded, but a match it changes has started: a director must rule.',
            { matchId, resultId: result.id, affectedMatchIds: affected },
          ),
        };
      }
      const moved = await this.matches.updateMatch(
        db,
        matchId,
        { from: ['final'], version: match.version },
        {
          winnerSide: scored.winnerSide,
          outcome: scored.outcome,
          games: scored.games,
          winnerEntry: entryOfSide(match, scored.winnerSide),
        },
      );
      if (moved === null) throw transitionRefusal(match.status, matchId);
      const advanced = await this.advance(db, tournament, division);
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'result_corrected',
        reason,
        detail: { matchId, resultId: result.id, held: false },
      });
      return {
        value: await this.detail(db, { ...context, match: moved }),
        notices: [
          { kind: 'result_final', tournamentId, matchId, resultId: result.id, how: 'corrected' },
          ...advanced,
        ],
      };
    });
  }

  /**
   * A director upholds a held correction: it becomes the match's result, the
   * matches that have not started are re-seated, and the ones that had started
   * stand as played (named in the audit row).
   */
  async upholdCorrection(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    reason: string,
  ): Promise<TournamentMatchDetailView> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      const { tournament, division, match } = context;
      this.assertDirector(context);
      assertRunning(tournament);
      const correction = await this.heldCorrection(db, match);
      const winnerSide = correction.winnerSide;
      if (winnerSide === null) throw transitionRefusal(match.status, matchId);
      const moved = await this.matches.updateMatch(
        db,
        matchId,
        { from: ['final'], version: match.version },
        {
          winnerSide,
          outcome: correction.outcome,
          games: correction.games,
          winnerEntry: entryOfSide(match, winnerSide),
          rulingRequiredAt: null,
        },
      );
      if (moved === null) throw transitionRefusal(match.status, matchId);
      const ruled = await this.matches.insertResult(db, {
        matchId,
        kind: 'ruled',
        games: correction.games,
        outcome: correction.outcome,
        winnerSide,
        reason,
        actorUserId: actor.userId,
      });
      const standing = await this.startedImpact(db, tournament, division, moved, null);
      const advanced = await this.advance(db, tournament, division);
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'result_ruled',
        reason,
        detail: {
          matchId,
          resultId: ruled.id,
          decision: 'uphold',
          correctionId: correction.id,
          standingMatchIds: standing,
        },
      });
      return {
        value: await this.detail(db, { ...context, match: moved }),
        notices: [
          { kind: 'result_final', tournamentId, matchId, resultId: ruled.id, how: 'ruled' },
          ...advanced,
        ],
      };
    });
  }

  /** A director rejects a held correction: the result the match stood on stands. */
  async rejectCorrection(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    reason: string,
  ): Promise<TournamentMatchDetailView> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      const { tournament, match } = context;
      this.assertDirector(context);
      assertRunning(tournament);
      const correction = await this.heldCorrection(db, match);
      const scored = this.standing(match);
      const ruled = await this.matches.insertResult(db, {
        matchId,
        kind: 'ruled',
        games: scored.games,
        outcome: scored.outcome,
        winnerSide: scored.winnerSide,
        reason,
        actorUserId: actor.userId,
      });
      const moved = await this.matches.updateMatch(
        db,
        matchId,
        { from: ['final'], version: match.version },
        { rulingRequiredAt: null },
      );
      if (moved === null) throw transitionRefusal(match.status, matchId);
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action: 'result_ruled',
        reason,
        detail: { matchId, resultId: ruled.id, decision: 'reject', correctionId: correction.id },
      });
      return {
        value: await this.detail(db, { ...context, match: moved }),
        notices: [
          { kind: 'result_final', tournamentId, matchId, resultId: ruled.id, how: 'ruled' },
        ],
      };
    });
  }

  /**
   * The delayed job's and the sweep's act: a report nobody answered by its
   * deadline becomes final. Answers whether it moved anything; a match that
   * moved on (confirmed, disputed, ruled) or is not yet due is left alone.
   */
  async autoConfirm(tournamentId: string, matchId: string, now = new Date()): Promise<boolean> {
    return this.commit(async (db) => {
      const nothing = { value: false, notices: [] };
      const tournament = await this.store.tournamentById(db, tournamentId);
      if (tournament === null) return nothing;
      const peek = await this.matches.matchById(db, tournamentId, matchId);
      if (peek === null || !isOverdue(peek, now)) return nothing;
      await this.store.advisoryLock(db, matchesLockKey(peek.divisionId));
      const match = await this.matches.matchById(db, tournamentId, matchId, { forUpdate: true });
      if (match === null || !isOverdue(match, now)) return nothing;
      const division = await this.store.divisionById(db, tournamentId, match.divisionId);
      if (division === null) return nothing;
      const done = await this.finalize(
        db,
        { tournament, division, match, access: { staff: null, side: null } },
        { kind: 'confirmed', actorUserId: null, reason: null, how: 'auto_confirmed', now },
      );
      return { value: true, notices: done.notices };
    });
  }

  /** The sweep's backstop for lost auto-confirm jobs; answers how many it confirmed. */
  async sweep(now: Date, limit: number): Promise<number> {
    const due = await this.matches.overdueConfirmations(this.matches.pool, now, limit);
    let confirmed = 0;
    for (const row of due) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one transaction per match, in order
        if (await this.autoConfirm(row.tournamentId, row.matchId, now)) confirmed += 1;
      } catch (error) {
        this.logger.error(
          `auto-confirm of match ${row.matchId} failed; the next sweep retries: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }
    return confirmed;
  }

  /* ------------------------------------------------------ calls, courts */

  /** Staff calls a scheduled match to its court. */
  async call(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
  ): Promise<TournamentMatchDetailView> {
    return this.staffMove(actor, tournamentId, matchId, 'called', 'match_called');
  }

  /** Staff marks a called match as being played. */
  async start(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
  ): Promise<TournamentMatchDetailView> {
    return this.staffMove(actor, tournamentId, matchId, 'in_progress', 'match_started');
  }

  /**
   * The organizer or a director sets (or clears) courts and times for one or
   * more matches (`TRN-6`). Every item is checked against every other
   * scheduled match of the tournament under the schedule lock; any problem
   * refuses the whole call (409 `schedule_conflict`, naming each). A change is
   * a new `schedule_version` and tells only that match's players.
   */
  async schedule(
    actor: TournamentActor,
    tournamentId: string,
    items: readonly ScheduleItem[],
  ): Promise<TournamentMatchDetailView[]> {
    return this.commit(async (db) => {
      const tournament = await this.store.tournamentById(db, tournamentId);
      if (tournament === null || tournament.status === 'draft') throw notFound();
      const staff = await this.staffOf(db, actor, tournament, true);
      if (staff !== 'organizer' && staff !== 'director') throw notFound();
      assertRunning(tournament);
      await this.store.advisoryLock(db, scheduleLockKey(tournamentId));
      const all = await this.matches.matchesOfTournament(db, tournamentId);
      const byId = new Map(all.map((row) => [row.id, row] as const));
      const seen = new Set<string>();
      for (const item of items) {
        const row = byId.get(item.matchId);
        if (row === undefined) throw notFound();
        if (seen.has(item.matchId)) {
          throw new TournamentRejectedError('schedule_conflict', 'A match is listed twice.', {
            problems: [],
            matchId: item.matchId,
          });
        }
        seen.add(item.matchId);
        if (!TOURNAMENT_MATCH_UNSTARTED.has(row.status)) {
          throw transitionRefusal(row.status, row.id);
        }
        const work = item.workEntryId ?? null;
        if (work !== null && work !== row.workEntryId) {
          // oxlint-disable-next-line no-await-in-loop -- one entry per item, refused before any write
          await this.assertWorkTeam(db, tournamentId, row, work);
        }
      }

      // TASK-248b (q1420): a rotating-partner game's partners play it too, so the
      // overlap, rest and commitment checks count them like the match's entries.
      const partners = await this.matches.partnersOf(
        db,
        all.map((row) => row.id),
      );
      const partnersOf = (row: ScoredMatchRow): string[] =>
        partners.filter((partner) => partner.matchId === row.id).map((partner) => partner.entryId);
      const entryIds = [
        ...new Set([...playingEntryIds(all, partners), ...all.map((row) => row.workEntryId)]),
      ].filter((id): id is string => id !== null);
      const members = await this.store.membersOf(db, entryIds);
      const accepted = (entryId: string | null, coaches: boolean): string[] =>
        entryId === null
          ? []
          : members.flatMap((member) =>
              member.entryId === entryId &&
              member.status === 'accepted' &&
              member.userId !== null &&
              (member.role === 'coach') === coaches
                ? [member.userId]
                : [],
            );
      const minutes = await this.matchMinutes(tournament);
      const rules =
        tournament.rulesetSnapshot === null ? null : scheduleRulesOf(rulesOf(tournament));
      const rest = rules?.minRestMinutes ?? (await this.config.get('tournament.min_rest_minutes'));
      const courtGroups = await this.matches.courtGroupsOf(db, tournamentId);
      const byDivision = new Map<string, ScoredMatchRow[]>();
      for (const row of all) {
        byDivision.set(row.divisionId, [...(byDivision.get(row.divisionId) ?? []), row]);
      }
      const slotOf = (
        row: ScoredMatchRow,
        at: Date,
        court: string | null,
        workEntryId: string | null,
      ): ScheduleSlot => ({
        matchId: row.id,
        startMs: at.getTime(),
        minutes,
        court,
        players: [
          ...new Set(
            [row.entryA, row.entryB, ...partnersOf(row)].flatMap((id) => accepted(id, false)),
          ),
        ],
        dependsOn: feederMatchIds(row, byDivision.get(row.divisionId) ?? []),
        entries: [row.entryA, row.entryB, ...partnersOf(row)].filter(
          (id): id is string => id !== null,
        ),
        coaches: [...new Set([...accepted(row.entryA, true), ...accepted(row.entryB, true)])],
        workEntryId,
      });
      const candidates = items.flatMap((item) => {
        const row = byId.get(item.matchId);
        return row === undefined || item.scheduledAt === null
          ? []
          : [slotOf(row, item.scheduledAt, item.courtLabel, workOf(row, item))];
      });
      const others = all.flatMap((row) =>
        row.scheduledAt === null || row.status === 'void' || seen.has(row.id)
          ? []
          : [slotOf(row, row.scheduledAt, row.courtLabel, row.workEntryId)],
      );
      await this.assertLeagueWeeks(
        db,
        candidates.map((slot) => ({ slot, divisionId: byId.get(slot.matchId)?.divisionId ?? '' })),
      );
      const problems = scheduleProblems(candidates, others, rest, {
        courtGroups,
        maxMatchesPerDay: rules?.maxMatchesPerDay ?? null,
        dayOf: localDayOf(tournament.timezone),
      });
      if (problems.length > 0) {
        throw new TournamentRejectedError(
          'schedule_conflict',
          'The schedule clashes with another match, a player’s rest or the stage order.',
          { problems },
        );
      }

      const notices: TournamentNotice[] = [];
      const updated: ScoredMatchRow[] = [];
      for (const item of items) {
        const row = byId.get(item.matchId);
        if (row === undefined) continue;
        const workEntryId = workOf(row, item);
        const changed =
          item.courtLabel !== row.courtLabel ||
          (item.scheduledAt?.getTime() ?? null) !== (row.scheduledAt?.getTime() ?? null) ||
          workEntryId !== row.workEntryId;
        const status: TournamentMatchStatus =
          item.courtLabel !== null &&
          item.scheduledAt !== null &&
          row.entryA !== null &&
          row.entryB !== null
            ? 'scheduled'
            : 'unassigned';
        if (!changed && status === row.status) {
          updated.push(row);
          continue;
        }
        // oxlint-disable-next-line no-await-in-loop -- one conditional write per match, in order
        const moved = await this.matches.updateMatch(
          db,
          row.id,
          { from: ['unassigned', 'scheduled'], version: row.version },
          {
            courtLabel: item.courtLabel,
            scheduledAt: item.scheduledAt,
            workEntryId,
            status,
            bumpSchedule: changed,
          },
        );
        if (moved === null) throw transitionRefusal(row.status, row.id);
        // oxlint-disable-next-line no-await-in-loop -- in order
        await this.store.insertAudit(db, {
          tournamentId,
          actorUserId: actor.userId,
          action: 'match_scheduled',
          detail: {
            matchId: row.id,
            courtLabel: item.courtLabel,
            scheduledAt: item.scheduledAt?.toISOString() ?? null,
            workEntryId,
            scheduleVersion: moved.scheduleVersion,
          },
        });
        if (changed && moved.status === 'scheduled') {
          notices.push({
            kind: 'match_scheduled',
            tournamentId,
            matchId: row.id,
            scheduleVersion: moved.scheduleVersion,
          });
        }
        updated.push(moved);
      }
      return { value: await this.details(db, tournament, updated, actor.userId, staff), notices };
    });
  }

  /**
   * TASK-248b (q1426): every candidate of a division that is a circuit stop
   * naming a league week must sit on a court that week booked and inside its
   * window. The week is read, never booked, through `VENUE_LEAGUE_FACTS`; a week
   * that is not booked (or a process without the port) refuses the whole call
   * rather than guessing the stop's courts.
   */
  private async assertLeagueWeeks(
    db: Db,
    candidates: readonly { readonly slot: ScheduleSlot; readonly divisionId: string }[],
  ): Promise<void> {
    if (this.circuits === null || candidates.length === 0) return;
    const weeks = await this.circuits.leagueWeeksOf(db, [
      ...new Set(candidates.map((candidate) => candidate.divisionId)),
    ]);
    if (weeks.length === 0) return;
    const bookings = new Map<string, LeagueWeekBooking | null>();
    for (const row of weeks) {
      const key = `${row.venueLeagueId ?? ''}:${String(row.leagueWeek)}`;
      if (bookings.has(key)) continue;
      let fact: VenueLeagueWeekFact | null = null;
      if (row.venueLeagueId !== null && this.leagues !== null) {
        // oxlint-disable-next-line no-await-in-loop -- one read per distinct week, usually one
        fact = await this.leagues.weekOf(row.venueLeagueId, row.leagueWeek);
      }
      bookings.set(
        key,
        fact === null
          ? null
          : {
              week: row.leagueWeek,
              courts: fact.units,
              startMs: fact.startsAt.getTime(),
              endMs: fact.endsAt.getTime(),
            },
      );
    }
    const problems: LeagueWeekProblem[] = [];
    const unavailable: { stopId: string; circuitId: string; week: number }[] = [];
    for (const row of weeks) {
      const slots = candidates
        .filter((candidate) => candidate.divisionId === row.divisionId)
        .map((candidate) => candidate.slot);
      if (slots.length === 0) continue;
      const booking = bookings.get(`${row.venueLeagueId ?? ''}:${String(row.leagueWeek)}`) ?? null;
      if (booking === null) {
        unavailable.push({ stopId: row.stopId, circuitId: row.circuitId, week: row.leagueWeek });
        continue;
      }
      problems.push(...leagueWeekProblems(slots, booking));
    }
    if (unavailable.length > 0) {
      throw new TournamentRejectedError(
        'league_week_unavailable',
        'The league week this stop is played in is not booked, so its courts are unknown.',
        { stops: unavailable },
      );
    }
    if (problems.length > 0) {
      throw new TournamentRejectedError(
        'league_week_conflict',
        'A match is off the courts or outside the time its league week booked.',
        { problems },
      );
    }
  }

  /**
   * TASK-246 (q1384): the organizer or a director sets the tournament's
   * shared-floor groups — courts that are never used at once. Written under the
   * schedule lock, so no schedule call reads half of a change; the groups bind
   * the next schedule call and do not re-judge what is already scheduled.
   */
  async setCourtGroups(
    actor: TournamentActor,
    tournamentId: string,
    groups: TournamentCourtGroups,
  ): Promise<TournamentCourtGroupsView> {
    return this.store.transaction(async (db) => {
      const tournament = await this.store.tournamentById(db, tournamentId);
      if (tournament === null || tournament.status === 'draft') throw notFound();
      const staff = await this.staffOf(db, actor, tournament, true);
      if (staff !== 'organizer' && staff !== 'director') throw notFound();
      await this.store.advisoryLock(db, scheduleLockKey(tournamentId));
      await this.matches.setCourtGroups(db, tournamentId, groups);
      return { tournamentId, courtGroups: groups };
    });
  }

  /** TASK-246: the shared-floor groups, for the organizer or a director. */
  async courtGroups(
    actor: TournamentActor,
    tournamentId: string,
  ): Promise<TournamentCourtGroupsView> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || tournament.status === 'draft') throw notFound();
    const staff = await this.staffOf(db, actor, tournament, false);
    if (staff !== 'organizer' && staff !== 'director') throw notFound();
    return { tournamentId, courtGroups: await this.matches.courtGroupsOf(db, tournamentId) };
  }

  /**
   * TASK-246 (q1385): a work team is an entry of the match's own division that
   * holds its place. That it is not one of the match's entries, and that it
   * plays or works nothing else then, is `scheduleProblems`' (`work_self`,
   * `work_conflict`).
   */
  private async assertWorkTeam(
    db: Db,
    tournamentId: string,
    match: ScoredMatchRow,
    entryId: string,
  ): Promise<void> {
    const entry = await this.store.entryInTournament(db, tournamentId, entryId);
    if (
      entry === null ||
      entry.divisionId !== match.divisionId ||
      !WORK_ADMISSIONS.has(entry.admission)
    ) {
      throw new TournamentRejectedError(
        'work_team_invalid',
        'A work team is a standing entry of the match’s division.',
        { matchId: match.id, workEntryId: entryId },
      );
    }
  }

  /* --------------------------------------------------------------- reads */

  /** One match as the viewer sees it; a report past its deadline is settled first. */
  async matchView(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    now = new Date(),
  ): Promise<TournamentMatchDetailView> {
    const peek = await this.matches.matchById(this.matches.pool, tournamentId, matchId);
    if (peek !== null && isOverdue(peek, now)) await this.autoConfirm(tournamentId, matchId, now);
    const db = this.store.pool;
    return this.detail(db, await this.scope(db, actor, tournamentId, matchId, false));
  }

  /**
   * "My matches": every match of the tournament for its staff, the viewer's
   * own for a player (an empty list for anybody else).
   */
  async myMatches(
    actor: TournamentActor,
    tournamentId: string,
    now = new Date(),
  ): Promise<TournamentMatchDetailView[]> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || tournament.status === 'draft') throw notFound();
    if (!(await this.gate.sportIsOn(tournament.sport, actor.flags))) throw notFound();
    let all = await this.matches.matchesOfTournament(db, tournamentId);
    const overdue = all.filter((row) => isOverdue(row, now));
    if (overdue.length > 0) {
      for (const row of overdue) {
        // oxlint-disable-next-line no-await-in-loop -- one transaction per match, in order
        await this.autoConfirm(tournamentId, row.id, now);
      }
      all = await this.matches.matchesOfTournament(db, tournamentId);
    }
    const staff = await this.staffOf(db, actor, tournament, false);
    if (staff !== null) return this.details(db, tournament, all, actor.userId, staff);
    const partners = await this.matches.partnersOf(
      db,
      all.map((row) => row.id),
    );
    const members = await this.store.membersOf(db, playingEntryIds(all, partners));
    const mine = all.filter(
      (row) =>
        sideOf(
          row,
          members,
          actor.userId,
          partners.filter((partner) => partner.matchId === row.id),
        ) !== null,
    );
    return this.details(db, tournament, mine, actor.userId, null);
  }

  /**
   * A division's pool standings, recomputed from final results with the
   * snapshot's tiebreak order (`TRN-8`); each row says why it ranks there. A
   * withdrawn entry's results leave the table (USA Pickleball 15.B.4.a). Public,
   * with the public pages' rule: a draft, or a sport switched off for the
   * visitor, is a 404.
   */
  async standings(
    tournamentId: string,
    divisionId: string,
    flags: FlagContext,
  ): Promise<TournamentStandingsView> {
    const db = this.store.pool;
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || tournament.status === 'draft') throw notFound();
    if (!(await this.gate.sportIsOn(tournament.sport, flags))) throw notFound();
    const division = await this.store.divisionById(db, tournamentId, divisionId);
    if (division === null) throw notFound();
    const rules = rulesOf(tournament);
    const [rows, entries] = await Promise.all([
      this.matches.matchesOfDivision(db, divisionId),
      this.store.entriesOfDivision(db, divisionId),
    ]);
    const names = new Map(entries.map((entry) => [entry.id, entry.displayName] as const));
    const withdrawn = withdrawnOf(entries);
    const pooled = rows.filter(
      (row) => row.stageKind === 'round_robin' || row.stageKind === 'pools',
    );
    const pools = [...new Set(pooled.map((row) => row.pool))].toSorted(
      (x, y) => (x ?? -1) - (y ?? -1),
    );
    const views: TournamentPoolStandingsView[] = pools.map((pool) => {
      const inPool = pooled.filter((row) => row.pool === pool);
      const ranked = rankPool({
        entries: entriesOfMatches(inPool),
        results: poolResultsOf(inPool, standingGamesFor(rules)),
        withdrawn,
        order: tiebreakOrderOf(rules),
        lotSeed: `${divisionId}:${String(pool ?? 0)}`,
      });
      return {
        pool,
        complete: inPool.every((row) => row.status === 'final' || row.status === 'void'),
        rows: ranked.map((standing) => ({
          entryId: standing.entryId,
          displayName: names.get(standing.entryId) ?? 'Former player',
          rank: standing.rank,
          played: standing.stats.played,
          won: standing.stats.won,
          lost: standing.stats.lost,
          gamesWon: standing.stats.gamesWon,
          gamesLost: standing.stats.gamesLost,
          pointsFor: standing.stats.pointsFor,
          pointsAgainst: standing.stats.pointsAgainst,
          decidedBy: standing.decidedBy,
          explanation: standingExplanation(standing),
        })),
      };
    });
    return { divisionId, tiebreakOrder: [...tiebreakOrderOf(rules)], pools: views };
  }

  /* ------------------------------------------------------------- helpers */

  /** Runs a transaction, then its job and notices, then any refusal it decided. */
  private async commit<T>(work: (db: Db) => Promise<Outcome<T>>): Promise<T> {
    const outcome = await this.store.transaction(work);
    if (outcome.confirmJob !== undefined) await this.enqueueConfirm(outcome.confirmJob);
    await this.notifier.send(outcome.notices);
    await this.announceFinal(outcome.notices);
    if (outcome.refusal !== undefined) throw outcome.refusal;
    return outcome.value;
  }

  /**
   * TASK-248d (`TRN-12`, q1453): `tournament.match.final` for each result the
   * transaction made final. Best-effort and never thrown: the tournament sweep
   * hands the JEIGER rating any final match whose announcement was lost.
   */
  private async announceFinal(notices: readonly TournamentNotice[]): Promise<void> {
    if (this.events === null) return;
    for (const notice of notices) {
      if (notice.kind !== 'result_final') continue;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one or two per commit, in the order decided
        await this.events.publish({
          name: 'tournament.match.final',
          actor: { type: 'system' },
          subject: { type: 'tournament_match', id: notice.matchId },
          payload: {
            tournamentId: notice.tournamentId,
            matchId: notice.matchId,
            resultId: notice.resultId,
          },
        });
      } catch (error) {
        this.logger.warn(
          `tournament.match.final for ${notice.matchId} was not published: ` +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }
  }

  private async enqueueConfirm(job: TournamentScoreConfirmJob & { at: Date }): Promise<void> {
    if (this.queues === null) return;
    try {
      const data: TournamentScoreConfirmJob = {
        tournamentId: job.tournamentId,
        matchId: job.matchId,
        resultId: job.resultId,
      };
      await this.queues.add(TOURNAMENT_QUEUE, TOURNAMENT_SCORE_CONFIRM_JOB, data, {
        idempotencyKey: scoreConfirmJobKey(job.matchId, job.resultId),
        delay: Math.max(0, job.at.getTime() - Date.now()),
      });
    } catch (error) {
      // Survivable: the sweep and the next read confirm an overdue report.
      this.logger.error(
        `could not enqueue the auto-confirm of match ${job.matchId}; the sweep will: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** The match and who the actor is to it; a write locks the division, then the match. */
  private async scope(
    db: Db,
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    write: boolean,
  ): Promise<MatchContext> {
    const tournament = await this.store.tournamentById(db, tournamentId);
    if (tournament === null || tournament.status === 'draft') throw notFound();
    const peek = await this.matches.matchById(db, tournamentId, matchId);
    if (peek === null) throw notFound();
    if (write) await this.store.advisoryLock(db, matchesLockKey(peek.divisionId));
    const match = write
      ? await this.matches.matchById(db, tournamentId, matchId, { forUpdate: true })
      : peek;
    if (match === null) throw notFound();
    const division = await this.store.divisionById(db, tournamentId, match.divisionId);
    if (division === null) throw notFound();
    const staff = await this.staffOf(db, actor, tournament, write);
    let side: MatchSide | null = null;
    if (await this.gate.sportIsOn(tournament.sport, actor.flags)) {
      const partners = await this.matches.partnersOf(db, [match.id]);
      side = sideOf(
        match,
        await this.store.membersOf(db, playingEntryIds([match], partners)),
        actor.userId,
        partners,
      );
    }
    if (staff === null && side === null) throw notFound();
    return { tournament, division, match, access: { staff, side } };
  }

  /**
   * The actor's staff standing: the organizer (a write asks the run gate, so the
   * completion grant applies), or a director or scorer with the tournaments
   * flags on in their own context; `null` otherwise.
   */
  private async staffOf(
    db: Db,
    actor: TournamentActor,
    tournament: TournamentRow,
    write: boolean,
  ): Promise<TournamentStaffKind | null> {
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

  private assertDirector(context: MatchContext): void {
    const { staff } = context.access;
    if (staff !== 'organizer' && staff !== 'director') throw notFound();
  }

  private assertReady(match: ScoredMatchRow): void {
    if (match.entryA === null || match.entryB === null) {
      throw new TournamentRejectedError(
        'match_not_ready',
        'Both sides of this match are not known yet.',
        { matchId: match.id },
      );
    }
  }

  /** Confirming and disputing: the other side's, while the report waits. */
  private assertAnswering(match: ScoredMatchRow, access: Access): void {
    if (access.side === null) throw transitionRefusal(match.status, match.id);
    if (match.status !== 'awaiting_confirmation') throw transitionRefusal(match.status, match.id);
    if (access.side === match.reportedBySide) {
      throw new TournamentRejectedError(
        'own_report',
        'The other side confirms or disputes a score you reported.',
        { matchId: match.id },
      );
    }
  }

  /** The score, validated against the frozen ruleset (the final with the final's games). */
  private async verdict(
    db: Db,
    tournament: TournamentRow,
    match: ScoredMatchRow,
    report: MatchReport,
  ): Promise<Scored> {
    const division = await this.matches.matchesOfDivision(db, match.divisionId);
    // TASK-245b (q1441): a table tennis team division's match is a tie, reported as rubbers won.
    const tie = (await this.store.divisionById(db, tournament.id, match.divisionId))?.formatSettings
      .teamTie;
    const verdict = validateMatchReport(rulesOf(tournament), report, {
      final: isFinalMatch(match, division),
      ...(tie === undefined
        ? {}
        : {
            teamTie: {
              rubbers: teamTieRubbersOf(tie.system).length,
              stopOnClinch: tie.stopOnClinch,
            },
          }),
    });
    if (!verdict.ok) {
      throw new TournamentRejectedError(
        'invalid_score',
        'That score is not possible under this tournament’s rules.',
        { problem: verdict.problem, ...(verdict.game === undefined ? {} : { game: verdict.game }) },
      );
    }
    return {
      games: report.games.map((game) => ({ a: game.a, b: game.b })),
      outcome: verdict.outcome,
      winnerSide: verdict.winner,
    };
  }

  /** The result a reported or final match stands on. */
  private standing(match: ScoredMatchRow): Scored {
    if (match.outcome === null || match.winnerSide === null) {
      throw transitionRefusal(match.status, match.id);
    }
    return { games: match.games, outcome: match.outcome, winnerSide: match.winnerSide };
  }

  /** The correction a held match waits on: the newest `corrected` row of its log. */
  private async heldCorrection(db: Db, match: ScoredMatchRow): Promise<ResultRow> {
    if (match.status !== 'final' || match.rulingRequiredAt === null) {
      throw transitionRefusal(match.status, match.id);
    }
    const correction = (await this.matches.resultsOf(db, [match.id])).findLast(
      (row) => row.kind === 'corrected',
    );
    if (correction === undefined) throw transitionRefusal(match.status, match.id);
    return correction;
  }

  /**
   * A match becomes final — on the reported result, or on `scored` (a
   * ruling) — and the division advances. Answers the moved row, the log row
   * and the notices.
   */
  private async finalize(
    db: Db,
    context: MatchContext,
    input: {
      readonly kind: 'confirmed' | 'ruled';
      readonly actorUserId: string | null;
      readonly reason: string | null;
      readonly how: FinalHow;
      readonly now: Date;
      readonly scored?: Scored;
    },
  ): Promise<{ match: ScoredMatchRow; resultId: string; notices: TournamentNotice[] }> {
    const { tournament, division, match } = context;
    assertMove(match, 'final');
    const scored = input.scored ?? this.standing(match);
    const result = await this.matches.insertResult(db, {
      matchId: match.id,
      kind: input.kind,
      games: scored.games,
      outcome: scored.outcome,
      winnerSide: scored.winnerSide,
      reason: input.reason,
      actorUserId: input.actorUserId,
    });
    const moved = await this.matches.updateMatch(
      db,
      match.id,
      { from: [match.status], version: match.version },
      {
        status: 'final',
        winnerSide: scored.winnerSide,
        outcome: scored.outcome,
        games: scored.games,
        winnerEntry: entryOfSide(match, scored.winnerSide),
        confirmDueAt: null,
        reportedBySide: null,
      },
    );
    if (moved === null) throw transitionRefusal(match.status, match.id);
    await this.goLive(db, tournament);
    const advanced = await this.advance(db, tournament, division);
    return {
      match: moved,
      resultId: result.id,
      notices: [
        {
          kind: 'result_final',
          tournamentId: tournament.id,
          matchId: match.id,
          resultId: result.id,
          how: input.how,
        },
        ...advanced,
      ],
    };
  }

  /**
   * Re-seats every bracket match of the division that has not started from its
   * sources (`planSeats`), moves stage statuses, and answers the notices for
   * matches that became playable on a court already set. A started match whose
   * sources now say otherwise stands: only a correction asks about it.
   */
  private async advance(
    db: Db,
    tournament: TournamentRow,
    division: DivisionRow,
  ): Promise<TournamentNotice[]> {
    const rows = await this.matches.matchesOfDivision(db, division.id);
    const entries = await this.store.entriesOfDivision(db, division.id);
    const plan = planSeats({
      matches: rows,
      withdrawn: withdrawnOf(entries),
      order: tiebreakOrderOf(rulesOf(tournament)),
      standingGames: standingGamesFor(rulesOf(tournament)),
      lotSeed: division.id,
    });
    const notices: TournamentNotice[] = [];
    const after = new Map(rows.map((row) => [row.id, row] as const));
    for (const change of seatChanges(plan, rows)) {
      if (change.started) continue;
      const row = after.get(change.matchId);
      if (row === undefined) continue;
      const playable =
        change.reset !== 'void' &&
        change.entryA !== null &&
        change.entryB !== null &&
        row.courtLabel !== null &&
        row.scheduledAt !== null;
      const status: TournamentMatchStatus =
        change.reset === 'void' ? 'void' : playable ? 'scheduled' : 'unassigned';
      // oxlint-disable-next-line no-await-in-loop -- one conditional write per match, in order
      const moved = await this.matches.updateMatch(
        db,
        row.id,
        {
          from: change.reset === 'reopen' ? ['void'] : ['unassigned', 'scheduled'],
          version: row.version,
        },
        { entryA: change.entryA, entryB: change.entryB, status, bumpSchedule: playable },
      );
      if (moved === null) continue;
      after.set(moved.id, moved);
      if (playable) {
        notices.push({
          kind: 'match_scheduled',
          tournamentId: tournament.id,
          matchId: moved.id,
          scheduleVersion: moved.scheduleVersion,
        });
      }
    }
    for (const stage of await this.store.stagesOf(db, division.id)) {
      const inStage = [...after.values()].filter((row) => row.stageId === stage.id);
      // TASK-248 (q1396): a Swiss stage is finished only once its last round is paired too;
      // TASK-248a (q1420): a rotating-partner stage likewise, once its last round is generated.
      const swissLeft =
        stage.kind === 'swiss' || stage.kind === 'rotating_partners'
          ? // oxlint-disable-next-line no-await-in-loop -- a stage or two
            await this.pairedRoundsLeft(db, stage.id, stage.kind)
          : 0;
      const done =
        swissLeft === 0 &&
        inStage.length > 0 &&
        inStage.every((row) => row.status === 'final' || row.status === 'void');
      if (done && stage.status !== 'complete') {
        // oxlint-disable-next-line no-await-in-loop -- a stage or two
        await this.matches.setStageStatus(db, stage.id, 'complete');
      } else if (
        !done &&
        stage.status === 'pending' &&
        stage.kind === 'single_elimination' &&
        plan.poolsComplete
      ) {
        // oxlint-disable-next-line no-await-in-loop -- a stage or two
        await this.matches.setStageStatus(db, stage.id, 'generated');
      } else if (!done && stage.status === 'complete') {
        // TASK-245a: a re-opened reset makes a finished double elimination unfinished again.
        // oxlint-disable-next-line no-await-in-loop -- a stage or two
        await this.matches.setStageStatus(db, stage.id, 'generated');
      }
    }
    return notices;
  }

  /**
   * The started matches whose entries a change to `match` would alter, beyond
   * the ones already standing apart from their sources. `scored` is the
   * proposed result; `null` asks about the match as it is now.
   */
  private async startedImpact(
    db: Db,
    tournament: TournamentRow,
    division: DivisionRow,
    match: ScoredMatchRow,
    scored: Scored | null,
  ): Promise<string[]> {
    const rows = await this.matches.matchesOfDivision(db, division.id);
    const entries = await this.store.entriesOfDivision(db, division.id);
    const input = {
      withdrawn: withdrawnOf(entries),
      order: tiebreakOrderOf(rulesOf(tournament)),
      standingGames: standingGamesFor(rulesOf(tournament)),
      lotSeed: division.id,
    };
    const started = (matches: readonly ScoredMatchRow[]) =>
      seatChanges(planSeats({ ...input, matches }), rows).filter((change) => change.started);
    if (scored === null) return started(rows).map((change) => change.matchId);
    const before = new Set(started(rows).map(seatKey));
    const proposed = rows.map((row) =>
      row.id === match.id
        ? Object.assign({}, row, {
            winnerSide: scored.winnerSide,
            outcome: scored.outcome,
            games: scored.games,
            winnerEntry: entryOfSide(row, scored.winnerSide),
          })
        : row,
    );
    return started(proposed)
      .filter((change) => !before.has(seatKey(change)))
      .map((change) => change.matchId);
  }

  /** Staff's call and start: one move, audited; a call tells the players. */
  private async staffMove(
    actor: TournamentActor,
    tournamentId: string,
    matchId: string,
    to: 'called' | 'in_progress',
    action: 'match_called' | 'match_started',
  ): Promise<TournamentMatchDetailView> {
    return this.commit(async (db) => {
      const context = await this.scope(db, actor, tournamentId, matchId, true);
      const { tournament, match } = context;
      if (context.access.staff === null) throw notFound();
      assertRunning(tournament);
      this.assertReady(match);
      assertMove(match, to);
      const moved = await this.matches.updateMatch(
        db,
        matchId,
        { from: [match.status], version: match.version },
        { status: to },
      );
      if (moved === null) throw transitionRefusal(match.status, matchId);
      await this.goLive(db, tournament);
      await this.store.insertAudit(db, {
        tournamentId,
        actorUserId: actor.userId,
        action,
        detail: { matchId },
      });
      const notices: TournamentNotice[] =
        to === 'called' ? [{ kind: 'match_called', tournamentId, matchId }] : [];
      return { value: await this.detail(db, { ...context, match: moved }), notices };
    });
  }

  /** TASK-248: the rounds of a Swiss stage not paired yet. */
  /** Rounds a paired-later stage (Swiss, rotating partners) has still to write. */
  private async pairedRoundsLeft(
    db: Db,
    stageId: string,
    kind: 'swiss' | 'rotating_partners',
  ): Promise<number> {
    const stored = await this.matches.stageSettings(db, stageId);
    const settings =
      kind === 'swiss'
        ? SwissStageSettingsSchema.safeParse(stored)
        : RotatingStageSettingsSchema.safeParse(stored);
    return settings.success ? settings.data.rounds - settings.data.roundsPaired : 0;
  }

  /** The first match played moves the tournament `draw_locked → live` (a racing second is a no-op). */
  private async goLive(db: Db, tournament: TournamentRow): Promise<void> {
    if (tournament.status !== 'draw_locked') return;
    await this.store.moveTournament(db, tournament.id, 'draw_locked', 'live');
  }

  private async matchMinutes(tournament: TournamentRow): Promise<number> {
    if (tournament.rulesetSnapshot !== null) return rulesOf(tournament).matchMinutes;
    return this.config.get('tournament.match_minutes_default');
  }

  private async detail(db: Db, context: MatchContext): Promise<TournamentMatchDetailView> {
    const [view] = await this.details(
      db,
      context.tournament,
      [context.match],
      null,
      context.access.staff,
      context.access.side,
    );
    if (view === undefined) throw notFound();
    return view;
  }

  /** Views of many matches; `viewerId` (when given) decides each one's side. */
  private async details(
    db: Db,
    tournament: TournamentRow,
    rows: readonly ScoredMatchRow[],
    viewerId: string | null,
    staff: TournamentStaffKind | null,
    knownSide: MatchSide | null = null,
  ): Promise<TournamentMatchDetailView[]> {
    if (rows.length === 0) return [];
    const partners = await this.matches.partnersOf(
      db,
      rows.map((row) => row.id),
    );
    const entryIds = playingEntryIds(rows, partners);
    const namedIds = [
      ...new Set([
        ...entryIds,
        ...rows.flatMap((row) => (row.workEntryId === null ? [] : [row.workEntryId])),
      ]),
    ];
    const divisionIds = [...new Set(rows.map((row) => row.divisionId))];
    const [entries, members, results, divisions] = await Promise.all([
      Promise.all(namedIds.map(async (id) => this.store.entryById(db, id))),
      viewerId === null ? Promise.resolve([]) : this.store.membersOf(db, entryIds),
      this.matches.resultsOf(
        db,
        rows.map((row) => row.id),
      ),
      Promise.all(divisionIds.map(async (id) => this.store.divisionById(db, tournament.id, id))),
    ]);
    const names = new Map(
      entries.flatMap((entry) => (entry === null ? [] : [[entry.id, entry.displayName] as const])),
    );
    const divisionNames = new Map(
      divisions.flatMap((division) =>
        division === null ? [] : [[division.id, division.name] as const],
      ),
    );
    const ref = (id: string | null) =>
      id === null ? null : { id, displayName: names.get(id) ?? 'Former player' };
    const running = RUNNING.has(tournament.status);
    return rows.map((row) => {
      const latest = results.findLast((result) => result.matchId === row.id);
      const own = partners.filter((partner) => partner.matchId === row.id);
      const side = viewerId === null ? knownSide : sideOf(row, members, viewerId, own);
      const partnerA = own.find((partner) => partner.side === 'a');
      const partnerB = own.find((partner) => partner.side === 'b');
      return {
        id: row.id,
        tournamentId: tournament.id,
        divisionId: row.divisionId,
        divisionName: divisionNames.get(row.divisionId) ?? '',
        stageId: row.stageId,
        stageKind: row.stageKind,
        ...(row.bracket === null ? {} : { bracket: row.bracket }),
        pool: row.pool,
        round: row.round,
        slot: row.slot,
        thirdPlace: row.thirdPlace,
        entryA: ref(row.entryA),
        entryB: ref(row.entryB),
        status: row.status,
        winnerEntry: row.winnerEntry,
        outcome: row.outcome,
        games: row.games.map((game) => ({ a: game.a, b: game.b })),
        courtLabel: row.courtLabel,
        scheduledAt: row.scheduledAt?.toISOString() ?? null,
        // TASK-246 (q1385): omitted when none, so an app built before it still parses the match.
        ...(row.workEntryId === null
          ? {}
          : {
              workEntry: {
                id: row.workEntryId,
                displayName: names.get(row.workEntryId) ?? 'Former player',
              },
            }),
        // TASK-248a (q1420): a rotating-partner game's partners; omitted for every other match.
        ...(partnerA === undefined || partnerB === undefined
          ? {}
          : {
              partners: {
                a: {
                  id: partnerA.entryId,
                  displayName: names.get(partnerA.entryId) ?? 'Former player',
                },
                b: {
                  id: partnerB.entryId,
                  displayName: names.get(partnerB.entryId) ?? 'Former player',
                },
              },
            }),
        scheduleVersion: row.scheduleVersion,
        confirmDueAt: row.confirmDueAt?.toISOString() ?? null,
        reportedBySide: row.reportedBySide,
        rulingRequired: row.rulingRequiredAt !== null,
        latestResult: latest === undefined ? null : resultView(latest),
        viewer: viewerOf(row, { staff, side }, running),
      };
    });
  }
}

/** One seat change, as a key two plans compare by. */
function seatKey(change: {
  readonly matchId: string;
  readonly entryA: string | null;
  readonly entryB: string | null;
}): string {
  return `${change.matchId}:${change.entryA ?? '-'}:${change.entryB ?? '-'}`;
}

function isOverdue(match: ScoredMatchRow, now: Date): boolean {
  return (
    match.status === 'awaiting_confirmation' &&
    match.confirmDueAt !== null &&
    match.confirmDueAt.getTime() <= now.getTime()
  );
}

/** Entries whose pool results leave the standings (USA Pickleball 15.B.4.a). */
function withdrawnOf(
  entries: readonly { readonly id: string; readonly admission: string }[],
): ReadonlySet<string> {
  return new Set(
    entries
      .filter((entry) => entry.admission === 'withdrawn' || entry.admission === 'disqualified')
      .map((entry) => entry.id),
  );
}
