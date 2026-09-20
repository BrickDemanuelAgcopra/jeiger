/**
 * `business_posts` — the only code that reads or writes the table (P82).
 *
 * Two things here are load-bearing rather than plumbing.
 *
 * **{@link claimForPublish} is one conditional update whose success *is* the
 * decision.** `UPDATE … WHERE id = $1 AND status = 'scheduled' AND publish_at =
 * $2 RETURNING id` — the P67 `attachConversation` idiom. A redelivered job, a
 * sweep racing the delayed job, and two workers on the same post all reduce to
 * "exactly one `UPDATE` matched", so the announcement that follows can only
 * happen once. Checking and then updating would leave a window between them.
 *
 * **The `UPDATE … RETURNING` goes through a CTE.** `manager.query` on a bare
 * `UPDATE … RETURNING` hands back `[rows, affected]` rather than rows (P50), so
 * every caller of a naive version gets `undefined`. Wrapping it in
 * `WITH updated AS (...) SELECT * FROM updated` makes the statement a `SELECT`
 * and the result an ordinary array.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import type { BusinessPostStatus } from '@jeiger/contracts';

import { BusinessPostRow } from './business-post.entity.js';

/** What the sweep and the public read page by. */
export interface PostPage {
  readonly limit: number;
  readonly offset: number;
}

@Injectable()
export class BusinessPostStore {
  constructor(
    @InjectRepository(BusinessPostRow) private readonly posts: Repository<BusinessPostRow>,
    private readonly dataSource: DataSource,
  ) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async insert(row: Partial<BusinessPostRow>, manager?: EntityManager): Promise<BusinessPostRow> {
    const repository = this.manager(manager).getRepository(BusinessPostRow);
    return repository.save(repository.create(row));
  }

  find(id: string, manager?: EntityManager): Promise<BusinessPostRow | null> {
    return this.manager(manager).getRepository(BusinessPostRow).findOne({ where: { id } });
  }

  /** The row lock every decision takes before it re-reads. */
  lock(id: string, manager: EntityManager): Promise<BusinessPostRow | null> {
    return manager
      .getRepository(BusinessPostRow)
      .findOne({ where: { id }, lock: { mode: 'pessimistic_write' } });
  }

  async update(
    id: string,
    patch: Partial<BusinessPostRow>,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).getRepository(BusinessPostRow).update({ id }, patch);
  }

  /**
   * Take a scheduled post live, if and only if it is still the post the caller
   * decided about.
   *
   * Returns `true` for the one caller whose `UPDATE` matched. Everyone else —
   * a redelivered job, the sweep arriving a second after the delayed job, a
   * post whose author moved its instant or took it down — gets `false` and
   * announces nothing.
   *
   * `publishAt` is compared rather than trusted: it is the instant the *job*
   * was scheduled for, and a row that no longer claims it is a row whose
   * schedule changed after the job was enqueued.
   */
  async claimForPublish(
    id: string,
    publishAt: Date | null,
    now: Date,
    manager: EntityManager,
  ): Promise<boolean> {
    // `IS NOT DISTINCT FROM` rather than `=`, because "publish now" is a null
    // `publish_at` and `null = null` is null, not true.
    const rows = await manager.query<{ id: string }[]>(
      `WITH updated AS (
         UPDATE business_posts
            SET status = 'published', published_at = $3, updated_at = now()
          WHERE id = $1
            AND status = 'scheduled'
            AND review_status = 'approved'
            AND publish_at IS NOT DISTINCT FROM $2
          RETURNING id
       )
       SELECT id FROM updated`,
      [id, publishAt, now],
    );
    return rows.length > 0;
  }

  /** The same conditional claim for expiry. */
  async claimForExpiry(id: string, expiresAt: Date, manager: EntityManager): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH updated AS (
         UPDATE business_posts
            SET status = 'expired', updated_at = now()
          WHERE id = $1
            AND status = 'published'
            AND expires_at IS NOT DISTINCT FROM $2
          RETURNING id
       )
       SELECT id FROM updated`,
      [id, expiresAt],
    );
    return rows.length > 0;
  }

  /** This listing's posts in a given set of statuses, newest live first. */
  async listForBusiness(
    businessId: string,
    statuses: readonly BusinessPostStatus[],
    page: PostPage,
  ): Promise<{ items: BusinessPostRow[]; total: number }> {
    const [items, total] = await this.posts.findAndCount({
      where: { businessId, status: In([...statuses]) },
      order: { publishedAt: 'DESC', createdAt: 'DESC' },
      take: page.limit,
      skip: page.offset,
    });
    return { items, total };
  }

  /** How many posts count against `business.posts_max_live`. Asked under the listing's lock. */
  countLive(businessId: string, manager?: EntityManager): Promise<number> {
    return this.manager(manager)
      .getRepository(BusinessPostRow)
      .countBy({
        businessId,
        status: In(['published', 'scheduled'] satisfies BusinessPostStatus[]),
      });
  }

  /** The sweep's two questions, in one statement each. */
  duePublish(now: Date, limit: number): Promise<BusinessPostRow[]> {
    return this.posts
      .createQueryBuilder('p')
      .where('p.status = :status', { status: 'scheduled' })
      .andWhere('p.review_status = :review', { review: 'approved' })
      .andWhere('p.publish_at IS NOT NULL')
      .andWhere('p.publish_at <= :now', { now })
      .orderBy('p.publish_at', 'ASC')
      .take(limit)
      .getMany();
  }

  dueExpiry(now: Date, limit: number): Promise<BusinessPostRow[]> {
    return this.posts
      .createQueryBuilder('p')
      .where('p.status = :status', { status: 'published' })
      .andWhere('p.expires_at IS NOT NULL')
      .andWhere('p.expires_at <= :now', { now })
      .orderBy('p.expires_at', 'ASC')
      .take(limit)
      .getMany();
  }

  /** The moderation queue. */
  async listForReview(
    reviewStatus: string,
    page: PostPage,
  ): Promise<{ items: BusinessPostRow[]; total: number }> {
    const [items, total] = await this.posts.findAndCount({
      where: { reviewStatus: reviewStatus as BusinessPostRow['reviewStatus'] },
      order: { createdAt: 'ASC' },
      take: page.limit,
      skip: page.offset,
    });
    return { items, total };
  }

  /** `AUTH-6`: a post carries its author's id and nothing else about them. */
  async detachAuthor(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(BusinessPostRow)
      .update({ createdBy: userId }, { createdBy: null });
    return result.affected ?? 0;
  }
}
