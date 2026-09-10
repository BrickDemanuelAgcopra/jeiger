/**
 * `friendships` — the only code that reads or writes the table.
 *
 * Everything here takes an *unordered* pair and normalises it through
 * `friendshipPair()` before touching a row. That is the one rule this file
 * exists to enforce: the table's primary key is `(low, high)` with a
 * `CHECK (low < high)`, so a caller that got the order wrong would either
 * violate the check or — worse — write a second row for a pair that already has
 * one. No method here takes `low` and `high` separately.
 *
 * The consequence for readers is that a friendship row is *not* oriented: which
 * side of it a given account is on is a property of the ids, not of the row. So
 * `otherOf()` is what turns a row into "the other person", and the list queries
 * project it in SQL rather than in a loop.
 */

import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, Repository } from 'typeorm';
import { friendshipPair, type FriendshipState } from '@jeiger/contracts';

import { FriendshipRow } from '../entities/friendship.entity.js';

/** A friendship as one side of it sees it. */
export interface FriendView {
  readonly userId: string;
  readonly state: FriendshipState;
  readonly requestedBy: string;
  readonly requestedAt: Date;
  readonly respondedAt: Date | null;
}

@Injectable()
export class FriendStore {
  constructor(
    @InjectRepository(FriendshipRow) private readonly friendships: Repository<FriendshipRow>,
  ) {}

  private repo(manager?: EntityManager): Repository<FriendshipRow> {
    return manager?.getRepository(FriendshipRow) ?? this.friendships;
  }

  /** The row for a pair, in whichever order the caller has them. */
  async find(a: string, b: string, manager?: EntityManager): Promise<FriendshipRow | null> {
    if (a === b) return null;
    const { low, high } = friendshipPair(a, b);
    return this.repo(manager).findOne({ where: { userLowId: low, userHighId: high } });
  }

  /**
   * The same row, locked for update.
   *
   * Accepting a request and withdrawing it at the same instant are a
   * read-modify-write on one row, and the state machine's whole value is that
   * `pending → accepted → removed` cannot interleave into `pending → removed →
   * accepted`. `FOR UPDATE` is what makes the check-then-write atomic; the
   * primary key already stops two *creates* from racing.
   */
  async findForUpdate(a: string, b: string, manager: EntityManager): Promise<FriendshipRow | null> {
    if (a === b) return null;
    const { low, high } = friendshipPair(a, b);
    return manager
      .getRepository(FriendshipRow)
      .createQueryBuilder('friendship')
      .setLock('pessimistic_write')
      .where('friendship.user_low_id = :low AND friendship.user_high_id = :high', { low, high })
      .getOne();
  }

  async areFriends(a: string, b: string): Promise<boolean> {
    const row = await this.find(a, b);
    return row?.state === 'accepted';
  }

  /** Open a request, or reopen one on an existing row. */
  async request(
    requesterId: string,
    targetId: string,
    now: Date,
    manager: EntityManager,
  ): Promise<FriendshipRow> {
    const { low, high } = friendshipPair(requesterId, targetId);
    const repo = manager.getRepository(FriendshipRow);

    await repo
      .createQueryBuilder()
      .insert()
      .values({
        userLowId: low,
        userHighId: high,
        state: 'pending',
        requestedBy: requesterId,
        requestedAt: now,
        respondedAt: null,
        createdAt: now,
      })
      .orUpdate(
        ['state', 'requested_by', 'requested_at', 'responded_at'],
        ['user_low_id', 'user_high_id'],
      )
      .execute();

    const row = await repo.findOne({ where: { userLowId: low, userHighId: high } });
    /* c8 ignore next 3 -- unreachable: the upsert above wrote it. */
    if (row === null) throw new Error('The friendship was neither written nor found.');
    return row;
  }

  /** Move an existing row to a new state. The service has already checked the transition. */
  async setState(
    a: string,
    b: string,
    state: FriendshipState,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    const { low, high } = friendshipPair(a, b);
    await manager
      .getRepository(FriendshipRow)
      .update({ userLowId: low, userHighId: high }, { state, respondedAt: now });
  }

  /**
   * Delete the row outright.
   *
   * Only the block path uses this. Everything else moves the row to `removed` or
   * `declined`, because those states are what a cool-off is measured from — but
   * a blocked pair must not keep a row that a later unblock could reopen into a
   * friendship neither of them asked for again.
   */
  async deletePair(a: string, b: string, manager: EntityManager): Promise<boolean> {
    const { low, high } = friendshipPair(a, b);
    const result = await manager
      .getRepository(FriendshipRow)
      .delete({ userLowId: low, userHighId: high });
    return (result.affected ?? 0) > 0;
  }

  /**
   * One side's view of their friendships in a given state.
   *
   * The `CASE` is what makes the pair readable: a person is `user_low_id` in
   * some of their rows and `user_high_id` in the others, and a client wants
   * "the other person" either way.
   */
  async list(
    userId: string,
    state: FriendshipState,
    limit: number,
    offset: number,
  ): Promise<{ items: FriendView[]; total: number }> {
    const base = this.friendships
      .createQueryBuilder('friendship')
      .where('(friendship.user_low_id = :userId OR friendship.user_high_id = :userId)', { userId })
      .andWhere('friendship.state = :state', { state });

    const total = await base.getCount();

    const rows: RawFriendRow[] = await base
      .clone()
      .select(
        'CASE WHEN friendship.user_low_id = :userId THEN friendship.user_high_id ' +
          'ELSE friendship.user_low_id END',
        'user_id',
      )
      .addSelect('friendship.state', 'state')
      .addSelect('friendship.requested_by', 'requested_by')
      .addSelect('friendship.requested_at', 'requested_at')
      .addSelect('friendship.responded_at', 'responded_at')
      .orderBy('friendship.requested_at', 'DESC')
      .limit(limit)
      .offset(offset)
      .getRawMany();

    return { items: rows.map(toFriendView), total };
  }

  /**
   * Pending requests, split by who asked.
   *
   * `incoming` is what the other person opened and this account has to answer;
   * `outgoing` is what this account is waiting on. One query with a predicate
   * rather than two methods, because they differ only in the direction of the
   * comparison and a caller that got them the wrong way round would show
   * "accept" on their own request.
   */
  async pending(
    userId: string,
    direction: 'incoming' | 'outgoing',
    limit: number,
    offset: number,
  ): Promise<{ items: FriendView[]; total: number }> {
    const comparison = direction === 'outgoing' ? '=' : '<>';
    const base = this.friendships
      .createQueryBuilder('friendship')
      .where('(friendship.user_low_id = :userId OR friendship.user_high_id = :userId)', { userId })
      .andWhere(`friendship.requested_by ${comparison} :userId`)
      .andWhere(`friendship.state = 'pending'`);

    const total = await base.getCount();
    const rows: RawFriendRow[] = await base
      .clone()
      .select(
        'CASE WHEN friendship.user_low_id = :userId THEN friendship.user_high_id ' +
          'ELSE friendship.user_low_id END',
        'user_id',
      )
      .addSelect('friendship.state', 'state')
      .addSelect('friendship.requested_by', 'requested_by')
      .addSelect('friendship.requested_at', 'requested_at')
      .addSelect('friendship.responded_at', 'responded_at')
      .orderBy('friendship.requested_at', 'DESC')
      .limit(limit)
      .offset(offset)
      .getRawMany();

    return { items: rows.map(toFriendView), total };
  }

  /** Accepted friendships this account holds — checked against `social.friends_max`. */
  countAccepted(userId: string): Promise<number> {
    return this.friendships
      .createQueryBuilder('friendship')
      .where('(friendship.user_low_id = :userId OR friendship.user_high_id = :userId)', { userId })
      .andWhere(`friendship.state = 'accepted'`)
      .getCount();
  }

  /** Requests this account has outstanding — checked against the pending ceiling. */
  countOutgoingPending(userId: string): Promise<number> {
    return this.friendships.countBy({ requestedBy: userId, state: 'pending' });
  }

  /** Every account this one is an accepted friend of. The activity feed's audience. */
  async friendIds(userId: string): Promise<string[]> {
    const rows: { user_id: string }[] = await this.friendships
      .createQueryBuilder('friendship')
      .select(
        'CASE WHEN friendship.user_low_id = :userId THEN friendship.user_high_id ' +
          'ELSE friendship.user_low_id END',
        'user_id',
      )
      .where('(friendship.user_low_id = :userId OR friendship.user_high_id = :userId)', { userId })
      .andWhere(`friendship.state = 'accepted'`)
      .getRawMany();
    return rows.map((row) => row.user_id);
  }

  /** Every friendship row this account appears in. The erasure and export path. */
  rowsFor(userId: string): Promise<FriendshipRow[]> {
    return this.friendships
      .createQueryBuilder('friendship')
      .where('friendship.user_low_id = :userId OR friendship.user_high_id = :userId', { userId })
      .orderBy('friendship.requested_at', 'DESC')
      .getMany();
  }

  /** `AUTH-6`: remove every friendship this account is part of. */
  async eraseFor(userId: string, manager: EntityManager): Promise<number> {
    const result = await manager
      .getRepository(FriendshipRow)
      .createQueryBuilder()
      .delete()
      .where('user_low_id = :userId OR user_high_id = :userId', { userId })
      .execute();
    return result.affected ?? 0;
  }
}

/** The raw projection the two list queries share. */
interface RawFriendRow {
  user_id: string;
  state: FriendshipState;
  requested_by: string;
  requested_at: Date;
  responded_at: Date | null;
}

function toFriendView(row: RawFriendRow): FriendView {
  return {
    userId: row.user_id,
    state: row.state,
    requestedBy: row.requested_by,
    requestedAt: row.requested_at,
    respondedAt: row.responded_at,
  };
}
