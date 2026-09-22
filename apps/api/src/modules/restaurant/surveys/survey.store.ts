/**
 * `guest_surveys` and `guest_survey_summaries` — the only code that reads or
 * writes either (P85d · `REV-3`; ADR-102).
 *
 * Its own store beside `RestaurantStore` for the reason `VenueBookingStore` is:
 * a table set with its own lifetime, its own lock and no overlap with the
 * room's. The survey reads a reservation through `RestaurantStore`, never
 * directly, so `reservations` keeps exactly one reader.
 *
 * **One lock, and it is not the room's.** `lockSurveySummary` guards "is this
 * venue's written summary being rebuilt right now"; taking `lockVenue` for it
 * would make a model call block a table being seated.
 *
 * `sentiment_score` is `numeric`, which `pg` hands back as a string. It is
 * turned into a number here and nowhere else, so nothing downstream ever
 * compares a string to a threshold.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  GuestSurveyTemplate,
  Sentiment,
  SurveyAspect,
  SurveyQuestionAnswer,
} from '@jeiger/contracts';
import { DataSource, LessThanOrEqual, type EntityManager } from 'typeorm';

import { GuestSurveyRow, GuestSurveySummaryRow } from '../entities/restaurant.entities.js';

const LOCK_SQL = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';

export interface NewGuestSurvey {
  readonly businessId: string;
  readonly reservationId: string;
  readonly userId: string | null;
  readonly tokenHash: string;
  readonly template: GuestSurveyTemplate;
  readonly sentAt: Date;
  readonly expiresAt: Date;
}

export interface SurveyAnswerWrite {
  readonly ratings: Partial<Record<SurveyAspect, number>>;
  readonly nps: number | null;
  readonly answers: readonly SurveyQuestionAnswer[];
  readonly comment: string | null;
  readonly answeredAt: Date;
}

export interface SurveySentimentWrite {
  readonly sentiment: Sentiment | null;
  readonly score: number | null;
  readonly analysedAt: Date;
}

export interface SurveySummaryWrite {
  readonly businessId: string;
  readonly windowDays: number;
  readonly responses: number;
  readonly summary: string | null;
  readonly promptKey: string | null;
  readonly promptVersion: number | null;
  readonly computedAt: Date;
}

@Injectable()
export class SurveyStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** "Is this venue's summary being rebuilt?" — never the room's lock. */
  async lockSurveySummary(businessId: string, manager: EntityManager): Promise<void> {
    await manager.query(LOCK_SQL, [`restaurant:survey-summary:${businessId}`]);
  }

  /* ------------------------------------------------------------------ surveys */

  /**
   * Create the survey for a visit, or answer `null` because one already exists.
   *
   * `ON CONFLICT (reservation_id) DO NOTHING` is what makes the delayed job
   * idempotent without a lock: a redelivery inserts nothing and the caller
   * learns it minted a token for a survey that was already sent, so it sends
   * nothing either.
   */
  async insertSurvey(survey: NewGuestSurvey): Promise<GuestSurveyRow | null> {
    const rows = await this.manager().query<GuestSurveyRow[]>(
      `INSERT INTO guest_surveys
         (business_id, reservation_id, user_id, token_hash, template, sent_at, expires_at)
       VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
       ON CONFLICT (reservation_id) DO NOTHING
       RETURNING *`,
      [
        survey.businessId,
        survey.reservationId,
        survey.userId,
        survey.tokenHash,
        JSON.stringify(survey.template),
        survey.sentAt,
        survey.expiresAt,
      ],
    );
    const row = rows[0];
    return row === undefined ? null : this.hydrate(row);
  }

  async findByTokenHash(tokenHash: string): Promise<GuestSurveyRow | null> {
    const row = await this.manager()
      .getRepository(GuestSurveyRow)
      .findOne({ where: { tokenHash } });
    return row === null ? null : this.hydrate(row);
  }

  async findSurvey(id: string): Promise<GuestSurveyRow | null> {
    const row = await this.manager().getRepository(GuestSurveyRow).findOne({ where: { id } });
    return row === null ? null : this.hydrate(row);
  }

  /** `FOR UPDATE`, for the one decision a survey has: it is being answered. */
  async lockSurvey(id: string, manager: EntityManager): Promise<GuestSurveyRow | null> {
    const row = await manager
      .getRepository(GuestSurveyRow)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
    return row === null ? null : this.hydrate(row);
  }

  async recordAnswer(id: string, write: SurveyAnswerWrite, manager: EntityManager): Promise<void> {
    await manager.getRepository(GuestSurveyRow).update(
      { id },
      {
        status: 'answered',
        answeredAt: write.answeredAt,
        ratings: write.ratings,
        nps: write.nps,
        answers: [...write.answers],
        comment: write.comment,
      },
    );
  }

  /**
   * Write what the model said about one comment.
   *
   * `analysed_at` is set whatever the answer was, including "nothing" — so a
   * comment nobody could label is tried once rather than on every redelivery,
   * and the dashboard's `unscored` count is a fact rather than a backlog.
   */
  async recordSentiment(
    id: string,
    write: SurveySentimentWrite,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager)
      .getRepository(GuestSurveyRow)
      .update(
        { id },
        {
          sentiment: write.sentiment,
          sentimentScore: write.score === null ? null : write.score.toFixed(3),
          analysedAt: write.analysedAt,
        },
      );
  }

  /** The venue's answered surveys inside the window, newest first. */
  async answeredSince(businessId: string, since: Date, limit: number): Promise<GuestSurveyRow[]> {
    const rows = await this.manager()
      .getRepository(GuestSurveyRow)
      .createQueryBuilder('survey')
      .where('survey.businessId = :businessId', { businessId })
      .andWhere("survey.status = 'answered'")
      .andWhere('survey.answeredAt >= :since', { since })
      .orderBy('survey.answeredAt', 'DESC')
      .limit(limit)
      .getMany();
    return rows.map((row) => this.hydrate(row));
  }

  /** How many were sent inside the window — the denominator a response rate needs. */
  async sentSince(businessId: string, since: Date): Promise<number> {
    return this.manager()
      .getRepository(GuestSurveyRow)
      .createQueryBuilder('survey')
      .where('survey.businessId = :businessId', { businessId })
      .andWhere('survey.sentAt >= :since', { since })
      .getCount();
  }

  /** The venue's surveys for its dashboard list, newest first. */
  async listSurveys(
    businessId: string,
    page: { readonly limit: number; readonly offset: number },
    answeredOnly: boolean,
  ): Promise<{ items: GuestSurveyRow[]; total: number }> {
    const query = this.manager()
      .getRepository(GuestSurveyRow)
      .createQueryBuilder('survey')
      .where('survey.businessId = :businessId', { businessId });
    if (answeredOnly) query.andWhere("survey.status = 'answered'");
    const [items, total] = await query
      .orderBy('survey.sentAt', 'DESC')
      .skip(page.offset)
      .take(page.limit)
      .getManyAndCount();
    return { items: items.map((row) => this.hydrate(row)), total };
  }

  /** Live surveys whose date has passed — the sweep's batch. */
  async lapsedSurveys(now: Date, limit: number): Promise<string[]> {
    const rows = await this.manager()
      .getRepository(GuestSurveyRow)
      .find({
        where: { status: 'sent', expiresAt: LessThanOrEqual(now) },
        select: { id: true },
        order: { expiresAt: 'ASC' },
        take: limit,
      });
    return rows.map((row) => row.id);
  }

  /**
   * Undo a survey that was written and whose invitation could not be enqueued.
   *
   * Safe precisely because nobody holds the link yet: the token was minted in
   * memory and never left, so deleting the row is the same as never having
   * written it, and the job's retry starts clean. It is the only `DELETE` in
   * this store, and it never runs once a survey has been announced.
   */
  async deleteSurvey(id: string): Promise<void> {
    await this.manager().getRepository(GuestSurveyRow).delete({ id });
  }

  async markExpired(id: string, manager: EntityManager): Promise<void> {
    await manager.getRepository(GuestSurveyRow).update({ id }, { status: 'expired' });
  }

  /* ---------------------------------------------------------------- summaries */

  async summaryOf(
    businessId: string,
    manager?: EntityManager,
  ): Promise<GuestSurveySummaryRow | null> {
    return this.manager(manager)
      .getRepository(GuestSurveySummaryRow)
      .findOne({ where: { businessId } });
  }

  /** Replaced whole: there is one paragraph per venue and a refresh is not an append. */
  async putSummary(write: SurveySummaryWrite, manager?: EntityManager): Promise<void> {
    await this.manager(manager).query(
      `INSERT INTO guest_survey_summaries
         (business_id, window_days, responses, summary, prompt_key, prompt_version, computed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (business_id) DO UPDATE
         SET window_days = EXCLUDED.window_days,
             responses = EXCLUDED.responses,
             summary = EXCLUDED.summary,
             prompt_key = EXCLUDED.prompt_key,
             prompt_version = EXCLUDED.prompt_version,
             computed_at = EXCLUDED.computed_at,
             updated_at = now()`,
      [
        write.businessId,
        write.windowDays,
        write.responses,
        write.summary,
        write.promptKey,
        write.promptVersion,
        write.computedAt,
      ],
    );
  }

  /* -------------------------------------------------------------- data rights */

  surveysOfUser(userId: string): Promise<GuestSurveyRow[]> {
    return this.manager()
      .getRepository(GuestSurveyRow)
      .find({ where: { userId }, order: { createdAt: 'ASC' } })
      .then((rows) => rows.map((row) => this.hydrate(row)));
  }

  /**
   * `AUTH-6`: the person's own words go, the venue's figures stay.
   *
   * A survey is *about the restaurant*, so deleting the row would silently
   * revise a venue's published averages when somebody closes their account.
   * What is personal is the account link, the free text and the label a model
   * put on that text — so those are removed and the ratings are left, detached,
   * exactly as a cancelled reservation keeps its place in the book.
   */
  async detachUser(userId: string, manager: EntityManager): Promise<number> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH detached AS (
         UPDATE guest_surveys
            SET user_id = NULL, comment = NULL, sentiment = NULL, sentiment_score = NULL,
                updated_at = now()
          WHERE user_id = $1
          RETURNING id)
       SELECT id FROM detached`,
      [userId],
    );
    return rows.length;
  }

  /** `numeric` arrives as a string from `pg`; nothing outside this file sees one. */
  private hydrate(row: GuestSurveyRow): GuestSurveyRow {
    row.ratings = row.ratings ?? {};
    row.answers = row.answers ?? [];
    return row;
  }
}

/** The sentiment score as a number, or `null` — the one place the column is read. */
export function sentimentScoreOf(row: GuestSurveyRow): number | null {
  if (row.sentimentScore === null) return null;
  const parsed = Number(row.sentimentScore);
  return Number.isFinite(parsed) ? parsed : null;
}
