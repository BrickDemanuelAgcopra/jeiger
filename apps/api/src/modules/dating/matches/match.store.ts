/**
 * `matches`, read and written (P67 · `DATE-4`; ADR-075 §1).
 *
 * Every write runs inside a transaction the service opens, under the **pair
 * advisory lock** (`hashtextextended(least || greatest, 0)` — the same lock
 * the swipe store takes for a like, so a match cannot be created while the
 * like that makes it is still being decided) and then the row itself
 * `FOR UPDATE`. The locks are transaction-scoped; nothing that needs a second
 * connection runs while they are held — the chat is opened, the jobs
 * scheduled and the notifications enqueued after commit.
 *
 * `UPDATE … RETURNING` goes through `manager.query` wrapped in a CTE (P50's
 * rule), because TypeORM hands back `[rows, count]` otherwise.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { MatchOrigin, MatchStatus } from '@jeiger/contracts';

import { MatchRow } from './match.entity.js';

/** Most recent rows an export carries. Beyond this it is a data dump, not a record. */
const EXPORT_LIMIT = 5_000;
/** How many of one person's matches a pause or a resume walks at once. */
const SWEEP_LIMIT = 500;

export interface NewMatch {
  readonly userA: string;
  readonly userB: string;
  readonly firstMover: string | null;
  readonly firstMoveBypass: boolean;
  readonly expiresAt: Date;
  readonly createdAt: Date;
  /**
   * P87c: how the pair came to be matched, and — for `event_qr` — where. Not
   * optional: the column has no default (the migration drops the one it
   * backfilled with), so every writer has to say, and a database CHECK pairs
   * the two fields.
   */
  readonly origin: MatchOrigin;
  readonly originEventId: string | null;
}

export interface MatchPatch {
  readonly status?: MatchStatus;
  readonly conversationId?: string | null;
  readonly firstMessageAt?: Date | null;
  readonly expiresAt?: Date;
  readonly pausedAt?: Date | null;
  readonly extendCount?: number;
  readonly rematchCount?: number;
  readonly unmatchedBy?: string | null;
  readonly unmatchedAt?: Date | null;
  readonly expiredAt?: Date | null;
}

export interface MatchListQuery {
  readonly status?: MatchStatus | undefined;
  /** `createdAt|id` of the last row seen, or `null` for the first page. */
  readonly cursor?: string | null | undefined;
  readonly limit: number;
}

@Injectable()
export class MatchStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** Serialise the two directions of one pair. Held until the transaction ends. */
  async lockPair(manager: EntityManager, a: string, b: string): Promise<void> {
    const [first, second] = a < b ? [a, b] : [b, a];
    await manager.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))`,
      [first, second],
    );
  }

  /** The row `FOR UPDATE`, or `null`. */
  async lockRow(manager: EntityManager, id: string): Promise<MatchRow | null> {
    return manager
      .getRepository(MatchRow)
      .createQueryBuilder('match')
      .setLock('pessimistic_write')
      .where('match.id = :id', { id })
      .getOne();
  }

  find(id: string, manager?: EntityManager): Promise<MatchRow | null> {
    return (manager ?? this.dataSource).getRepository(MatchRow).findOne({ where: { id } });
  }

  findByPair(a: string, b: string, manager?: EntityManager): Promise<MatchRow | null> {
    const [userA, userB] = a < b ? [a, b] : [b, a];
    return (manager ?? this.dataSource)
      .getRepository(MatchRow)
      .findOne({ where: { userA, userB } });
  }

  findByConversation(conversationId: string): Promise<MatchRow | null> {
    return this.dataSource.getRepository(MatchRow).findOne({ where: { conversationId } });
  }

  async insert(manager: EntityManager, input: NewMatch): Promise<MatchRow> {
    const repository = manager.getRepository(MatchRow);
    return repository.save(
      repository.create({
        userA: input.userA,
        userB: input.userB,
        status: 'active',
        conversationId: null,
        firstMover: input.firstMover,
        firstMoveBypass: input.firstMoveBypass,
        firstMessageAt: null,
        expiresAt: input.expiresAt,
        pausedAt: null,
        extendCount: 0,
        rematchCount: 0,
        unmatchedBy: null,
        unmatchedAt: null,
        expiredAt: null,
        origin: input.origin,
        originEventId: input.originEventId,
        createdAt: input.createdAt,
      }),
    );
  }

  /** Patch the row and hand back what it now says. */
  async update(manager: EntityManager, id: string, patch: MatchPatch): Promise<MatchRow> {
    const repository = manager.getRepository(MatchRow);
    await repository.update({ id }, { ...patch });
    const row = await repository.findOne({ where: { id } });
    /* c8 ignore next -- the row was locked by the caller, so it exists. */
    if (row === null) throw new Error(`match ${id} vanished under its own lock`);
    return row;
  }

  /**
   * Attach the chat, once. Answers whether *this* call attached it — the
   * moment a match's creation is complete, which is when its effects run.
   */
  async attachConversation(id: string, conversationId: string): Promise<boolean> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH attached AS (
         UPDATE matches SET conversation_id = $2, updated_at = now()
          WHERE id = $1 AND conversation_id IS NULL
          RETURNING id
       )
       SELECT id FROM attached`,
      [id, conversationId],
    );
    return rows.length === 1;
  }

  /**
   * The first move, recorded once: the conversation's match, if it is active
   * and nobody has written yet. Answers the row it changed, or `null`.
   */
  async recordFirstMove(conversationId: string, at: Date): Promise<MatchRow | null> {
    const rows = await this.dataSource.query<{ id: string }[]>(
      `WITH moved AS (
         UPDATE matches SET first_message_at = $2, updated_at = now()
          WHERE conversation_id = $1 AND status = 'active' AND first_message_at IS NULL
          RETURNING id
       )
       SELECT id FROM moved`,
      [conversationId, at],
    );
    const id = rows[0]?.id;
    return id === undefined ? null : this.find(id);
  }

  /** Every match of one person, newest first, by status when asked. */
  async listFor(userId: string, query: MatchListQuery): Promise<MatchRow[]> {
    const builder = this.dataSource
      .getRepository(MatchRow)
      .createQueryBuilder('match')
      .where('(match.user_a = :userId OR match.user_b = :userId)', { userId })
      .orderBy('match.created_at', 'DESC')
      .addOrderBy('match.id', 'DESC')
      .take(query.limit);
    if (query.status !== undefined) {
      builder.andWhere('match.status = :status', { status: query.status });
    }
    const cursor = decodeCursor(query.cursor ?? null);
    if (cursor !== null) {
      builder.andWhere(
        '(match.created_at < :createdAt OR (match.created_at = :createdAt AND match.id < :id))',
        cursor,
      );
    }
    return builder.getMany();
  }

  /** Both people hold an **active** match. The relation every registry asks. */
  async isActiveMatch(a: string, b: string): Promise<boolean> {
    if (a === b) return false;
    const row = await this.findByPair(a, b);
    return row !== null && row.status === 'active';
  }

  /**
   * P69 · *Suggest a Date*. The other seat of match `matchId` when `userId`
   * holds one and it is **active**, else `null` — the same "active" the
   * require-match rule asks, so a suggested date is never refused at send
   * for a reason the draft could have caught. Somebody else's match and a
   * missing id are one answer.
   */
  async activeCounterpartOf(userId: string, matchId: string): Promise<string | null> {
    const rows = await this.dataSource.query<{ other: string }[]>(
      `SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS other
         FROM matches
        WHERE id = $2 AND (user_a = $1 OR user_b = $1) AND status = 'active'`,
      [userId, matchId],
    );
    return rows[0]?.other ?? null;
  }

  /**
   * Everyone this person has a match row with, whatever its status — the
   * feed never shows a matched, expired or unmatched person again (PRD §12
   * q382). Paged, because a person's matches over years are a growing list.
   */
  async counterpartsOf(userId: string): Promise<string[]> {
    const rows = await this.dataSource.query<{ other: string }[]>(
      `SELECT CASE WHEN user_a = $1 THEN user_b ELSE user_a END AS other
         FROM matches
        WHERE user_a = $1 OR user_b = $1`,
      [userId],
    );
    return rows.map((row) => row.other);
  }

  /** The person's matches whose timer is running — what a Date Mode off pauses. */
  async runningFor(userId: string): Promise<MatchRow[]> {
    return this.dataSource
      .getRepository(MatchRow)
      .createQueryBuilder('match')
      .where('(match.user_a = :userId OR match.user_b = :userId)', { userId })
      .andWhere('match.status = :status', { status: 'active' })
      .andWhere('match.first_message_at IS NULL')
      .andWhere('match.paused_at IS NULL')
      .orderBy('match.created_at', 'ASC')
      .take(SWEEP_LIMIT)
      .getMany();
  }

  /** The person's paused matches — what a Date Mode on may resume. */
  async pausedFor(userId: string): Promise<MatchRow[]> {
    return this.dataSource
      .getRepository(MatchRow)
      .createQueryBuilder('match')
      .where('(match.user_a = :userId OR match.user_b = :userId)', { userId })
      .andWhere('match.status = :status', { status: 'active' })
      .andWhere('match.paused_at IS NOT NULL')
      .orderBy('match.created_at', 'ASC')
      .take(SWEEP_LIMIT)
      .getMany();
  }

  /** `AUTH-6`. The rows naming this person, both seats. Answers how many went. */
  async eraseFor(userId: string, manager?: EntityManager): Promise<number> {
    const result = await (manager ?? this.dataSource)
      .getRepository(MatchRow)
      .createQueryBuilder()
      .delete()
      .where('user_a = :userId OR user_b = :userId', { userId })
      .execute();
    return result.affected ?? 0;
  }

  /**
   * P70. "Ask match to verify" rows this person made or received, for the
   * `AUTH-6` export. Erasure needs no statement: the rows cascade with the match.
   */
  async verificationRequestsFor(
    userId: string,
  ): Promise<{ matchId: string; askedByYou: boolean; at: string }[]> {
    const rows: { match_id: string; requester_id: string; created_at: Date }[] =
      await this.dataSource.query(
        `SELECT match_id, requester_id, created_at
           FROM match_verification_requests
          WHERE requester_id = $1 OR target_id = $1
          ORDER BY created_at DESC`,
        [userId],
      );
    return rows.map((row) => ({
      matchId: row.match_id,
      askedByYou: row.requester_id === userId,
      at: new Date(row.created_at).toISOString(),
    }));
  }

  async exportFor(userId: string): Promise<MatchRow[]> {
    return this.dataSource
      .getRepository(MatchRow)
      .createQueryBuilder('match')
      .where('(match.user_a = :userId OR match.user_b = :userId)', { userId })
      .orderBy('match.created_at', 'DESC')
      .take(EXPORT_LIMIT)
      .getMany();
  }
}

/** `createdAt|id`, so a page boundary survives two matches created in one instant. */
export function encodeCursor(row: Pick<MatchRow, 'createdAt' | 'id'>): string {
  return `${row.createdAt.toISOString()}|${row.id}`;
}

export function decodeCursor(cursor: string | null): { createdAt: Date; id: string } | null {
  if (cursor === null) return null;
  const separator = cursor.indexOf('|');
  if (separator === -1) return null;
  const createdAt = new Date(cursor.slice(0, separator));
  const id = cursor.slice(separator + 1);
  if (Number.isNaN(createdAt.getTime()) || id.length === 0) return null;
  return { createdAt, id };
}
