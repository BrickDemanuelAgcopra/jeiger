/**
 * `follows` — the only code that reads or writes the table.
 *
 * A follow is one row per direction and unfollowing is a delete, which makes
 * this the simplest store in the module. The two things worth noting:
 *
 * **Following is idempotent.** `ON CONFLICT DO NOTHING` against the composite
 * primary key, so a double-tapped button is one row and not a 409. A follow is
 * a statement of interest, not a transaction; repeating it means the same thing
 * as saying it once.
 *
 * **Counts are counted, not stored.** Unlike `collections.follower_count`,
 * there is no denormalised counter on the followed entity — because the
 * followed entity lives in another module's table and maintaining a counter
 * there would be exactly the cross-module write CLAUDE.md forbids. A follower
 * count is a `COUNT(*)` on this index, and the modules that want one on a card
 * ask for it.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, In, Repository } from 'typeorm';
import type { FollowTargetType } from '@jeiger/contracts';

import { FollowRow } from '../entities/follow.entity.js';

@Injectable()
export class FollowStore {
  constructor(@InjectRepository(FollowRow) private readonly follows: Repository<FollowRow>) {}

  /** Idempotent. Returns whether a row was actually written. */
  async follow(
    followerId: string,
    targetType: FollowTargetType,
    targetId: string,
  ): Promise<boolean> {
    /*
     * `RETURNING` is what makes the answer honest, and it is PostgreSQL's
     * behaviour rather than a driver's: `ON CONFLICT DO NOTHING` returns **no
     * rows** when it swallowed the insert. TypeORM's `identifiers` is not a
     * substitute — it is populated from the entity's own primary-key values,
     * which this composite key has whether or not a row was written.
     */
    const result = await this.follows
      .createQueryBuilder()
      .insert()
      .values({ followerId, targetType, targetId })
      .orIgnore()
      .returning('follower_id')
      .execute();
    return Array.isArray(result.raw) && result.raw.length > 0;
  }

  async unfollow(
    followerId: string,
    targetType: FollowTargetType,
    targetId: string,
  ): Promise<boolean> {
    const result = await this.follows.delete({ followerId, targetType, targetId });
    return (result.affected ?? 0) > 0;
  }

  async exists(
    followerId: string,
    targetType: FollowTargetType,
    targetId: string,
  ): Promise<boolean> {
    return (await this.follows.countBy({ followerId, targetType, targetId })) > 0;
  }

  /**
   * P101g · whether this account follows **any** of these targets — an
   * enterprise audience's `followers` rule, asked about one viewer at a serve.
   */
  async followsAny(
    followerId: string,
    targetType: FollowTargetType,
    targetIds: readonly string[],
  ): Promise<boolean> {
    if (targetIds.length === 0) return false;
    return (
      (await this.follows.countBy({ followerId, targetType, targetId: In([...targetIds]) })) > 0
    );
  }

  /** What this account follows, of one type — the tabbed "following" list. */
  async following(
    followerId: string,
    targetType: FollowTargetType,
    limit: number,
    offset: number,
  ): Promise<{ items: FollowRow[]; total: number }> {
    const [items, total] = await this.follows.findAndCount({
      where: { followerId, targetType },
      order: { createdAt: 'DESC' },
      take: limit,
      skip: offset,
    });
    return { items, total };
  }

  /** Who follows this target, newest first. */
  async followers(
    targetType: FollowTargetType,
    targetId: string,
    limit: number,
    offset: number,
  ): Promise<{ items: FollowRow[]; total: number }> {
    const [items, total] = await this.follows.findAndCount({
      where: { targetType, targetId },
      order: { createdAt: 'DESC' },
      take: limit,
      skip: offset,
    });
    return { items, total };
  }

  /** How many of one type this account follows — checked against `social.follow_limits`. */
  countFollowing(followerId: string, targetType: FollowTargetType): Promise<number> {
    return this.follows.countBy({ followerId, targetType });
  }

  countFollowers(targetType: FollowTargetType, targetId: string): Promise<number> {
    return this.follows.countBy({ targetType, targetId });
  }

  /**
   * One keyset page of followers, oldest first — the fan-out read
   * (`FOLLOWER_AUDIENCE`, P82).
   *
   * Deliberately not `followers` with a different order: that method pages
   * with `skip`, which is right for a screen and wrong for a walk over a table
   * somebody is following while it runs. Ordered by `(created_at,
   * follower_id)` — a total order, because both are in the primary key — so a
   * follow arriving mid-walk lands on a page already passed or not yet reached,
   * and never on two.
   */
  followerKeysetPage(
    targetType: FollowTargetType,
    targetId: string,
    after: { createdAt: Date; followerId: string } | null,
    limit: number,
  ): Promise<FollowRow[]> {
    const query = this.follows
      .createQueryBuilder('f')
      .where('f.target_type = :targetType', { targetType })
      .andWhere('f.target_id = :targetId', { targetId })
      .orderBy('f.created_at', 'ASC')
      .addOrderBy('f.follower_id', 'ASC')
      .take(limit);

    if (after !== null) {
      query.andWhere('(f.created_at, f.follower_id) > (:createdAt, :followerId)', {
        createdAt: after.createdAt,
        followerId: after.followerId,
      });
    }

    return query.getMany();
  }

  /**
   * Drop the follow in both directions between two people.
   *
   * The block path. Scoped to `target_type = 'user'`, because blocking somebody
   * has nothing to say about a business either of them follows.
   */
  async unfollowBetweenUsers(a: string, b: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(FollowRow)
      .createQueryBuilder()
      .delete()
      .where(
        `target_type = 'user' AND ((follower_id = :a AND target_id = :b) OR (follower_id = :b AND target_id = :a))`,
        { a, b },
      )
      .execute();
    return result.affected ?? 0;
  }

  /** Every follow row this account is either side of. The export path. */
  rowsFor(userId: string): Promise<FollowRow[]> {
    return this.follows
      .createQueryBuilder('follow')
      .where(`follow.follower_id = :userId`, { userId })
      .orWhere(`follow.target_type = 'user' AND follow.target_id = :userId`, { userId })
      .orderBy('follow.created_at', 'DESC')
      .getMany();
  }

  /**
   * `AUTH-6`: remove the follows this account made **and** the follows of it.
   *
   * Both halves, because either one left behind is a record of a relationship
   * the person asked to have deleted — "who this account was interested in" and
   * "who was interested in this account" are both personal data about them.
   */
  async eraseFor(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(FollowRow)
      .createQueryBuilder()
      .delete()
      .where(`follower_id = :userId OR (target_type = 'user' AND target_id = :userId)`, { userId })
      .execute();
    return result.affected ?? 0;
  }
}
