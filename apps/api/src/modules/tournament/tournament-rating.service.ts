/**
 * The JEIGER rating (`TRN-12`; TASK-248d, PRD §12 q1453): JEIGER's own
 * Glicko-2 rating per account per sport, never a DUPR, UTR or USATT rating.
 *
 * ## How a match reaches the rating
 *
 * 1. `TournamentMatchService` announces `tournament.match.final` after the
 *    commit that made a result final (confirmed, ruled, auto-confirmed,
 *    corrected).
 * 2. `TournamentRatingListener` enqueues `tournament-rating-record` with the
 *    **match id as the idempotency key** — a redelivered envelope enqueues
 *    nothing.
 * 3. The worker's {@link record} writes `tournament_rating_matches` keyed by the
 *    match id (`ON CONFLICT DO NOTHING`), in the fixed UTC period of now
 *    (`tournament.rating_period_hours`), and enqueues that period's close at its
 *    end. A match is recorded once however often it arrives; the sweep records
 *    final matches the event missed.
 * 4. {@link closeDue} rates each ended period, oldest first, a sport at a time,
 *    under one advisory lock: it reads every recorded match **as it stands
 *    then** (so a correction before the period ends is what counts), leaves out
 *    what {@link ratingExclusion} names (forfeits, walkovers, retirements, team
 *    matches, a place with no account), rates every player in one Glicko-2 batch
 *    (`rateRatingPeriod`) from their pre-period rating (grown for periods sat
 *    out), and marks each match rated or excluded with why.
 *
 * A result corrected **after** its period was rated is not re-rated: the rating
 * is path-dependent and the record says when it was counted (q1453).
 *
 * Everything is behind `tournament_ratings` (with `tournaments`), asked with the
 * platform's own context in the worker and the viewer's on the reads; off,
 * nothing is recorded or rated and the reads answer 404.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  glicko2Idle,
  rateRatingPeriod,
  ratingBefore,
  ratingExclusion,
  ratingPeriodEnd,
  ratingPeriodOf,
  type Glicko2Rating,
  type Glicko2Settings,
  type RatingExclusion,
  type RatingPeriodMatch,
  type TournamentRatingsResponse,
  type TournamentSport,
  gameRatingInputOf,
  type GameResult,
} from '@jeiger/contracts';

import { QueueService } from '../../infra/queue/queue.service.js';
import { ConfigStore } from '../config/config-store.service.js';
import { SOCIAL_GRAPH, type SocialGraph } from '../social/blocks/social-graph.port.js';
import { TournamentStore, type Db } from './tournament.store.js';
import { TournamentRejectedError } from './tournament.errors.js';
import { TournamentGate, type TournamentActor } from './tournament-gate.service.js';
import { TournamentMatchStore } from './tournament-match.store.js';
import {
  TOURNAMENT_QUEUE,
  TOURNAMENT_RATING_CLOSE_JOB,
  TOURNAMENT_RATING_RECORD_JOB,
  ratingCloseJobKey,
  ratingRecordJobKey,
  type TournamentRatingRecordJob,
} from './tournament-queue.js';
import {
  RATINGS_LOCK_KEY,
  TournamentRatingStore,
  type RatingMatchFacts,
  type StoredRatingRow,
} from './tournament-rating.store.js';

/** The platform's own flag context: a job has no viewer. */
const SYSTEM_FLAGS = {};

/** The rating's numbers, read from config rows (q1453). */
interface RatingConfig {
  readonly initial: Glicko2Rating;
  readonly settings: Glicko2Settings;
  readonly periodHours: number;
}

/** A match's two sides as account ids, a place with no account `null`. */
interface Sides {
  readonly a: readonly (string | null)[];
  readonly b: readonly (string | null)[];
}

const notFound = (): TournamentRejectedError =>
  new TournamentRejectedError('not_found', 'No rating here.');

@Injectable()
export class TournamentRatingService {
  private readonly logger = new Logger(TournamentRatingService.name);

  constructor(
    private readonly store: TournamentStore,
    private readonly matches: TournamentMatchStore,
    private readonly ratings: TournamentRatingStore,
    private readonly gate: TournamentGate,
    private readonly config: ConfigStore,
    @Optional() @Inject(QueueService) private readonly queues: QueueService | null = null,
    @Optional() @Inject(SOCIAL_GRAPH) private readonly graph: SocialGraph | null = null,
  ) {}

  /** Whether the rating runs at all (the platform's context). */
  async enabled(): Promise<boolean> {
    return this.gate.featureIsOn('tournament_ratings', SYSTEM_FLAGS);
  }

  /** The listener's half: one job per match, keyed on the match. */
  async enqueueRecord(matchId: string): Promise<void> {
    if (this.queues === null) return;
    const data: TournamentRatingRecordJob = { matchId };
    await this.queues.add(TOURNAMENT_QUEUE, TOURNAMENT_RATING_RECORD_JOB, data, {
      idempotencyKey: ratingRecordJobKey(matchId),
    });
  }

  /**
   * Records a final match in the period of `now`, once. Answers whether this
   * call recorded it (`false`: off, no such match, or already recorded).
   */
  async record(matchId: string, now = new Date()): Promise<boolean> {
    if (!(await this.enabled())) return false;
    const db = this.ratings.pool;
    const sport = await this.ratings.sportOfMatch(db, matchId);
    if (sport === null) return false;
    const { periodHours } = await this.numbers();
    const period = ratingPeriodOf(now, periodHours);
    const recorded = await this.ratings.recordMatch(db, matchId, sport, period);
    if (recorded) await this.enqueueClose(period, periodHours);
    return recorded;
  }

  /**
   * TASK-262b (`EVT-24`, q1486, owner: "Competitive only"): a competitive
   * friendly game's confirmed result, recorded once in the period of `now` and
   * rated with that period's matches. Answers whether this call recorded it
   * (`false`: off, not ratable — see `gameRatingInputOf` — or already recorded).
   */
  async recordGame(
    input: { readonly eventId: string; readonly sport: string; readonly result: GameResult },
    now = new Date(),
  ): Promise<boolean> {
    if (!(await this.enabled())) return false;
    const rating = gameRatingInputOf(input.sport, input.result);
    if (rating === null) return false;
    const { periodHours } = await this.numbers();
    const period = ratingPeriodOf(now, periodHours);
    const recorded = await this.ratings.recordGame(this.ratings.pool, {
      resultId: input.result.id,
      eventId: input.eventId,
      sport: rating.sport,
      period,
      sideA: rating.sideA,
      sideB: rating.sideB,
      winner: rating.winner,
    });
    if (recorded) await this.enqueueClose(period, periodHours);
    return recorded;
  }

  /**
   * The sweep: records final matches no event recorded, then rates every ended
   * period. Answers how many periods were rated.
   */
  async sweep(now: Date, limit: number): Promise<number> {
    if (!(await this.enabled())) return 0;
    const { periodHours } = await this.numbers();
    const recorded = await this.ratings.recordUnrecordedFinals(
      this.ratings.pool,
      ratingPeriodOf(now, periodHours),
      limit,
    );
    if (recorded > 0) this.logger.log(`rating sweep recorded ${String(recorded)} missed match(es)`);
    return this.closeDue(now, limit);
  }

  /**
   * Rates every period that has ended, oldest first, one sport-period per
   * transaction under the ratings lock. Answers how many sport-periods it rated.
   */
  async closeDue(now: Date, limit: number): Promise<number> {
    if (!(await this.enabled())) return 0;
    const numbers = await this.numbers();
    const current = ratingPeriodOf(now, numbers.periodHours);
    let closed = 0;
    while (closed < limit) {
      // oxlint-disable-next-line no-await-in-loop -- periods in order: a later one starts from an earlier one's ratings
      const done = await this.store.transaction(async (db) => {
        await this.store.advisoryLock(db, RATINGS_LOCK_KEY);
        const next = await this.ratings.oldestPendingPeriod(db, current);
        if (next === null) return false;
        await this.ratePeriod(db, next.sport, next.period, numbers, now);
        return true;
      });
      if (!done) break;
      closed += 1;
    }
    return closed;
  }

  /** `GET /me/tournament-ratings`, `GET /tournament-ratings/:userId`. */
  async ratingsFor(
    viewer: TournamentActor,
    userId: string,
    now = new Date(),
  ): Promise<TournamentRatingsResponse> {
    if (!(await this.gate.featureIsOn('tournament_ratings', viewer.flags))) throw notFound();
    if (viewer.userId !== userId) {
      // Fail closed: a rating is not shown across a block, nor when blocks cannot be read.
      if (this.graph === null) throw notFound();
      if (await this.graph.isBlockedEitherWay(viewer.userId, userId)) throw notFound();
    }
    const numbers = await this.numbers();
    const current = ratingPeriodOf(now, numbers.periodHours);
    const rows = await this.ratings.ratingsOf(this.ratings.pool, null, [userId]);
    return {
      userId,
      ratings: rows.map((row) => {
        // Sitting out grows the RD (Glicko-2 step 6), so a stale rating reads as less sure.
        const shown = glicko2Idle(row, current - row.period - 1, numbers.settings);
        return {
          sport: row.sport,
          rating: Math.round(shown.rating),
          rd: Math.round(shown.rd),
          matches: row.matches,
          ratedAt: row.ratedAt.toISOString(),
        };
      }),
    };
  }

  /* ------------------------------------------------------------- helpers */

  private async ratePeriod(
    db: Db,
    sport: TournamentSport,
    period: number,
    numbers: RatingConfig,
    now: Date,
  ): Promise<void> {
    const pending = await this.ratings.pendingOf(db, sport, period);
    const facts = await this.ratings.matchFacts(
      db,
      pending.map((row) => row.matchId),
    );
    const sides = await this.sidesOf(db, facts);
    const rated: RatingPeriodMatch[] = [];
    const exclusions = new Map<string, RatingExclusion | null>();
    for (const row of pending) {
      const match = facts.find((candidate) => candidate.id === row.matchId);
      const side = sides.get(row.matchId) ?? { a: [], b: [] };
      const reason =
        match === undefined
          ? 'not_final'
          : ratingExclusion({ ...match, sideA: side.a, sideB: side.b });
      exclusions.set(row.matchId, reason);
      if (reason === null && match?.winnerSide != null) {
        rated.push({
          matchId: row.matchId,
          sideA: side.a.filter((id): id is string => id !== null),
          sideB: side.b.filter((id): id is string => id !== null),
          winner: match.winnerSide,
        });
      }
    }
    // TASK-262b (q1486): competitive friendly games of this sport-period, in the same batch.
    const games = await this.ratings.pendingGamesOf(db, sport, period);
    for (const game of games) {
      rated.push({
        matchId: game.resultId,
        sideA: game.sideA,
        sideB: game.sideB,
        winner: game.winner,
      });
    }
    const players = [...new Set(rated.flatMap((match) => [...match.sideA, ...match.sideB]))];
    const stored = new Map(
      (await this.ratings.ratingsOf(db, sport, players, { forUpdate: true })).map((row) => [
        row.userId,
        row,
      ]),
    );
    const before = (userId: string): Glicko2Rating => {
      const row = stored.get(userId);
      return ratingBefore(
        row === undefined ? null : { rating: row, period: row.period },
        period,
        numbers.initial,
        numbers.settings,
      );
    };
    const results = rateRatingPeriod(rated, before, numbers.settings);
    for (const [userId, result] of results) {
      const previous: StoredRatingRow | undefined = stored.get(userId);
      // oxlint-disable-next-line no-await-in-loop -- one row per player, in one transaction
      await this.ratings.upsertRating(db, {
        userId,
        sport,
        rating: result.rating.rating,
        rd: result.rating.rd,
        volatility: result.rating.volatility,
        matches: (previous?.matches ?? 0) + result.matches,
        period,
        ratedAt: now,
      });
    }
    for (const [matchId, reason] of exclusions) {
      // oxlint-disable-next-line no-await-in-loop -- one row per match, in one transaction
      await this.ratings.markRated(db, matchId, reason, now);
    }
    for (const game of games) {
      // oxlint-disable-next-line no-await-in-loop -- one row per result, in one transaction
      await this.ratings.markGameRated(db, game.resultId, now);
    }
  }

  /**
   * Each match's sides as accounts: an entry's playing members (captain,
   * partner) who accepted, and a rotating game's partner entry's too.
   */
  private async sidesOf(db: Db, facts: readonly RatingMatchFacts[]): Promise<Map<string, Sides>> {
    const partners = await this.matches.partnersOf(
      db,
      facts.map((match) => match.id),
    );
    const entryIds = [
      ...new Set(
        [
          ...facts.flatMap((match) => [match.entryA, match.entryB]),
          ...partners.map((partner) => partner.entryId),
        ].filter((id): id is string => id !== null),
      ),
    ];
    const members = await this.store.membersOf(db, entryIds);
    const playersOf = (entryId: string | null): (string | null)[] =>
      entryId === null
        ? []
        : members
            .filter(
              (member) =>
                member.entryId === entryId &&
                member.status === 'accepted' &&
                (member.role === 'captain' || member.role === 'partner'),
            )
            .map((member) => member.userId);
    const answer = new Map<string, Sides>();
    for (const match of facts) {
      const extra = (side: 'a' | 'b'): (string | null)[] =>
        partners
          .filter((partner) => partner.matchId === match.id && partner.side === side)
          .flatMap((partner) => playersOf(partner.entryId));
      answer.set(match.id, {
        a: [...playersOf(match.entryA), ...extra('a')],
        b: [...playersOf(match.entryB), ...extra('b')],
      });
    }
    return answer;
  }

  private async enqueueClose(period: number, periodHours: number): Promise<void> {
    if (this.queues === null) return;
    try {
      await this.queues.add(
        TOURNAMENT_QUEUE,
        TOURNAMENT_RATING_CLOSE_JOB,
        { period },
        {
          idempotencyKey: ratingCloseJobKey(period),
          delay: Math.max(0, ratingPeriodEnd(period, periodHours).getTime() - Date.now()),
        },
      );
    } catch (error) {
      // Survivable: the sweep rates every ended period.
      this.logger.error(
        `could not enqueue the close of rating period ${String(period)}; the sweep will: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  private async numbers(): Promise<RatingConfig> {
    const [rating, rdMax, rdMin, volatility, tau, periodHours] = await Promise.all([
      this.config.get('tournament.rating_initial'),
      this.config.get('tournament.rating_rd_initial'),
      this.config.get('tournament.rating_rd_min'),
      this.config.get('tournament.rating_volatility_initial'),
      this.config.get('tournament.rating_tau'),
      this.config.get('tournament.rating_period_hours'),
    ]);
    return {
      initial: { rating, rd: rdMax, volatility },
      settings: { tau, rdMin: Math.min(rdMin, rdMax), rdMax },
      periodHours,
    };
  }
}
