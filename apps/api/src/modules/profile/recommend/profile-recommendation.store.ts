/**
 * `profile_recommendations`, read and written (P87d · `PROF-6`; ADR-109 §4).
 *
 * Three of the writes are conditional, and each condition is the whole of a
 * guarantee the service claims:
 *
 * - **`markOpened`** is `UPDATE … WHERE opened_at IS NULL`, so the `opened`
 *   referral step is counted once however many times the link is read. It
 *   never fails a read.
 * - **`accept`** is `UPDATE … WHERE accepted_at IS NULL AND revoked_at IS
 *   NULL`, run under the row's own `FOR UPDATE`. That is the single-use
 *   guarantee: two people answering one link serialise here, and the second
 *   matches nothing.
 * - **`revoke`** is `UPDATE … WHERE accepted_at IS NULL AND revoked_at IS
 *   NULL`, so revoking twice is harmless and revoking something already
 *   accepted changes nothing rather than rewriting history.
 *
 * Every one of them is wrapped in a CTE, because `manager.query` on a bare
 * `UPDATE … RETURNING` hands back `[rows, affected]` (P50's rule, and P86b's
 * sighting of it being broken in the very module whose ADR states it).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';

import { ProfileRecommendationRow } from './profile-recommendation.entity.js';

/** One line of `AUTH-6`'s export: a link this account sent, and what became of it. */
export interface RecommendationExport {
  readonly subjectUserId: string;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly openedAt: string | null;
  readonly acceptedAt: string | null;
  readonly revokedAt: string | null;
}

/** The referral figures, counted over a window. */
export interface RecommendationTallyRow {
  readonly recommended: number;
  readonly opened: number;
  readonly accepted: number;
  readonly revoked: number;
}

@Injectable()
export class ProfileRecommendationStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /**
   * Serialise one sender's minting, so the live-link cap is counted under a
   * lock rather than read and then raced past.
   */
  async lockSender(senderUserId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [
      senderUserId,
    ]);
  }

  /** How many of this sender's links are still open at `now`. */
  async countLive(senderUserId: string, now: Date, manager?: EntityManager): Promise<number> {
    const rows = await this.manager(manager).query<{ live: string }[]>(
      `SELECT count(*)::text AS live
         FROM profile_recommendations
        WHERE sender_user_id = $1
          AND accepted_at IS NULL
          AND revoked_at IS NULL
          AND expires_at > $2`,
      [senderUserId, now],
    );
    return Number(rows[0]?.live ?? '0');
  }

  async insert(
    input: {
      readonly subjectUserId: string;
      readonly senderUserId: string;
      readonly tokenHash: string;
      readonly expiresAt: Date;
    },
    manager?: EntityManager,
  ): Promise<ProfileRecommendationRow> {
    const repository = this.manager(manager).getRepository(ProfileRecommendationRow);
    return repository.save(repository.create({ ...input }));
  }

  /** The link a token hash names, or `undefined`. */
  async findByHash(
    tokenHash: string,
    manager?: EntityManager,
  ): Promise<ProfileRecommendationRow | undefined> {
    return (
      (await this.manager(manager)
        .getRepository(ProfileRecommendationRow)
        .findOne({ where: { tokenHash } })) ?? undefined
    );
  }

  /** The same row, locked, for the decision that spends it. */
  async lockByHash(
    tokenHash: string,
    manager: EntityManager,
  ): Promise<ProfileRecommendationRow | undefined> {
    return (
      (await manager.getRepository(ProfileRecommendationRow).findOne({
        where: { tokenHash },
        lock: { mode: 'pessimistic_write' },
      })) ?? undefined
    );
  }

  async findOwn(id: string, senderUserId: string): Promise<ProfileRecommendationRow | undefined> {
    return (
      (await this.dataSource
        .getRepository(ProfileRecommendationRow)
        .findOne({ where: { id, senderUserId } })) ?? undefined
    );
  }

  /** This sender's links, newest first. */
  async listForSender(senderUserId: string, limit: number): Promise<ProfileRecommendationRow[]> {
    return this.dataSource.getRepository(ProfileRecommendationRow).find({
      where: { senderUserId },
      order: { createdAt: 'DESC' },
      take: limit,
    });
  }

  /** Stamp the first read. Answers whether **this** read was the first one. */
  async markOpened(id: string, now: Date): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH opened AS (
         UPDATE profile_recommendations
            SET opened_at = $2, updated_at = now()
          WHERE id = $1 AND opened_at IS NULL
          RETURNING id
       )
       SELECT id FROM opened`,
      [id, now],
    );
    return rows.length === 1;
  }

  /**
   * Spend the link, once. Answers whether **this** call spent it, which is
   * what the service turns into `accepted: true` or a 409.
   */
  async accept(
    manager: EntityManager,
    id: string,
    acceptedBy: string,
    now: Date,
  ): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH accepted AS (
         UPDATE profile_recommendations
            SET accepted_at = $3, accepted_by = $2, updated_at = now()
          WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL
          RETURNING id
       )
       SELECT id FROM accepted`,
      [id, acceptedBy, now],
    );
    return rows.length === 1;
  }

  /** Turn a link off. Answers whether this call is what turned it off. */
  async revoke(id: string, senderUserId: string, now: Date): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH revoked AS (
         UPDATE profile_recommendations
            SET revoked_at = $3, updated_at = now()
          WHERE id = $1
            AND sender_user_id = $2
            AND accepted_at IS NULL
            AND revoked_at IS NULL
          RETURNING id
       )
       SELECT id FROM revoked`,
      [id, senderUserId, now],
    );
    return rows.length === 1;
  }

  /* ------------------------------------------------------------ the figures */

  /**
   * The referral tallies over a window, counted from the rows.
   *
   * Recomputed, never incremented (P64's rule): a counter that drifts from the
   * table it claims to describe is worse than no counter. Every figure is
   * about links **created** in the window, so the four move together rather
   * than an acceptance being counted against a week its link did not belong
   * to.
   */
  async tallies(since: Date): Promise<RecommendationTallyRow> {
    const rows = await this.dataSource.query<Record<string, string>[]>(
      `SELECT count(*)::text                                          AS recommended,
              count(*) FILTER (WHERE opened_at   IS NOT NULL)::text   AS opened,
              count(*) FILTER (WHERE accepted_at IS NOT NULL)::text   AS accepted,
              count(*) FILTER (WHERE revoked_at  IS NOT NULL)::text   AS revoked
         FROM profile_recommendations
        WHERE created_at >= $1`,
      [since],
    );
    const row = rows[0];
    return {
      recommended: Number(row?.['recommended'] ?? '0'),
      opened: Number(row?.['opened'] ?? '0'),
      accepted: Number(row?.['accepted'] ?? '0'),
      revoked: Number(row?.['revoked'] ?? '0'),
    };
  }

  /* ------------------------------------------------------------ AUTH-6 */

  /**
   * Erasure: every link this account **sent**, every link **about** it and
   * every link it **accepted**, deleted.
   *
   * Deleted rather than detached, and that is P87c's lesson applied before it
   * could bite again: `accepted_at` and `accepted_by` are paired by a CHECK,
   * so nulling the second nulls the first with it and a spent link becomes
   * unspent — a copy somebody kept of the message would start working again.
   * And a row with its subject gone names a profile that no longer exists.
   */
  async eraseFor(userId: string): Promise<number> {
    const deleted = await this.dataSource
      .getRepository(ProfileRecommendationRow)
      .createQueryBuilder()
      .delete()
      .where('sender_user_id = :userId OR subject_user_id = :userId OR accepted_by = :userId', {
        userId,
      })
      .execute();
    return deleted.affected ?? 0;
  }

  async exportFor(userId: string): Promise<RecommendationExport[]> {
    const rows = await this.dataSource.getRepository(ProfileRecommendationRow).find({
      where: { senderUserId: userId },
      order: { createdAt: 'DESC' },
      take: 1_000,
    });
    return rows.map((row) => ({
      subjectUserId: row.subjectUserId,
      createdAt: row.createdAt.toISOString(),
      expiresAt: row.expiresAt.toISOString(),
      openedAt: row.openedAt?.toISOString() ?? null,
      acceptedAt: row.acceptedAt?.toISOString() ?? null,
      revokedAt: row.revokedAt?.toISOString() ?? null,
    }));
  }

  private manager(manager?: EntityManager): EntityManager | DataSource {
    return manager ?? this.dataSource;
  }
}
