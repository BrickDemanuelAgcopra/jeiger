/**
 * `user_blocks` and `user_reports` — the only code that reads either table.
 *
 * The *report* half is intake and nothing more: one write, and no query. `TS-1`
 * (P25) owns the queue, the case and the resolution, and a listing method here
 * with no console behind it would be a seam nobody had agreed the shape of.
 *
 * Two things it does that a repository call would not:
 *
 * **Every block read is an "either way" read.** There is no method that answers
 * "did A block B" on its own, because no caller in this codebase wants that
 * question and one that got it would eventually use it as if it were the whole
 * answer. `existsBetween` takes an unordered pair.
 *
 * **Blocking is a cascade, and it is one transaction.** Placing a block also
 * removes the friendship and both follows — a block that left a friend-list
 * entry behind would be a block the two people can still see each other
 * through — but those are `FriendStore`'s and `FollowStore`'s rows and they
 * delete their own. `BlockService` runs all three through one `manager`, which
 * is what the parameter on every write here is for.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, IsNull, Repository } from 'typeorm';
import type { UserReportReason } from '@jeiger/contracts';

import { UserBlockRow } from '../entities/user-block.entity.js';
import { UserReportRow } from '../entities/user-report.entity.js';

@Injectable()
export class BlockStore {
  constructor(
    @InjectRepository(UserBlockRow) private readonly blocks: Repository<UserBlockRow>,
    @InjectRepository(UserReportRow) private readonly reports: Repository<UserReportRow>,
  ) {}

  private blockRepo(manager?: EntityManager): Repository<UserBlockRow> {
    return manager?.getRepository(UserBlockRow) ?? this.blocks;
  }

  /**
   * Is there a block in either direction?
   *
   * One statement with two predicates rather than two queries: the pair is not
   * ordered, and issuing the second only when the first misses would double the
   * latency of the most common answer (no).
   */
  async existsBetween(a: string, b: string, manager?: EntityManager): Promise<boolean> {
    if (a === b) return false;
    const count = await this.blockRepo(manager)
      .createQueryBuilder('block')
      .where(
        '(block.blocker_id = :a AND block.blocked_id = :b) OR ' +
          '(block.blocker_id = :b AND block.blocked_id = :a)',
        { a, b },
      )
      .limit(1)
      .getCount();
    return count > 0;
  }

  /** Every account blocked in either direction. Used by set filters, never per row. */
  async idsBlockedWith(userId: string): Promise<string[]> {
    const rows: { other: string }[] = await this.blocks
      .createQueryBuilder('block')
      .select(
        'CASE WHEN block.blocker_id = :userId THEN block.blocked_id ELSE block.blocker_id END',
        'other',
      )
      .where('block.blocker_id = :userId OR block.blocked_id = :userId', { userId })
      .getRawMany();
    return [...new Set(rows.map((row) => row.other))];
  }

  /** The accounts this person has blocked, newest first — their own block list. */
  listPlacedBy(blockerId: string): Promise<UserBlockRow[]> {
    return this.blocks.find({ where: { blockerId }, order: { createdAt: 'DESC' } });
  }

  /**
   * Place a block. Idempotent: a second call on an existing pair changes
   * nothing and does not fail, so a double-tap is not a 409.
   */
  async place(blockerId: string, blockedId: string, manager?: EntityManager): Promise<void> {
    await this.blockRepo(manager)
      .createQueryBuilder()
      .insert()
      .values({ blockerId, blockedId })
      .orIgnore()
      .execute();
  }

  async remove(blockerId: string, blockedId: string): Promise<boolean> {
    const result = await this.blocks.delete({ blockerId, blockedId });
    return (result.affected ?? 0) > 0;
  }

  /*
   * ------------------------------------------------------------------ reports
   */

  /**
   * File a report.
   *
   * `ON CONFLICT DO NOTHING` against `user_reports_unique_key`, which is
   * `NULLS NOT DISTINCT` — so reporting the same person twice without a
   * conversation is one row rather than an unbounded pile, and the caller gets
   * the existing row back rather than a 409. A report is not a thing to be told
   * off for repeating.
   */
  async report(input: {
    reporterId: string;
    reportedUserId: string;
    conversationId: string | null;
    reason: UserReportReason;
    note: string | null;
  }): Promise<UserReportRow> {
    await this.reports
      .createQueryBuilder()
      .insert()
      .values({ ...input, state: 'open' })
      .orIgnore()
      .execute();

    /*
     * `IsNull()` rather than `null`, because TypeORM's `FindOptionsWhere` reads
     * a bare `null` as "no condition" — which would match the *first* report
     * this pair has, whatever conversation it names, and return the wrong row
     * for a context-free report filed after a conversation-scoped one.
     */
    const existing = await this.reports.findOne({
      where: {
        reporterId: input.reporterId,
        reportedUserId: input.reportedUserId,
        conversationId: input.conversationId === null ? IsNull() : input.conversationId,
      },
    });
    /* c8 ignore next 3 -- unreachable: the insert above either wrote the row or
       found it already there. Present so the return type is not a lie. */
    if (existing === null) {
      throw new Error('The report was neither written nor found.');
    }
    return existing;
  }
}
