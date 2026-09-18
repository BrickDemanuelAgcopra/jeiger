/**
 * `dating_swipes`, read and written (P66 · `DATE-1`; ADR-074 §1, §4).
 *
 * Every write runs inside a transaction the service opens and under two
 * advisory locks the service takes first:
 *
 * - **the actor lock** (`hashtextextended(actor_id, 0)`) serialises one
 *   person's swipes and backtracks, so a backtrack can never undo a row that
 *   stopped being the latest while it was deciding, and two identical likes
 *   cannot both believe the pair was empty;
 * - **the pair lock** (`hashtextextended(least || greatest, 0)`) is taken by a
 *   like before it writes and before it reads the reverse row, so two people
 *   liking each other in the same instant cannot both see "no like yet" — the
 *   P44 rule that a rule which reads across rows locks before it counts.
 *
 * The locks are transaction-scoped and released at commit; nothing that needs
 * a second connection runs while they are held (the quota is consumed before
 * the transaction and the log is written after it).
 *
 * `manager.query` is used for the writes because each returns something a
 * repository call cannot: `(xmax = 0) AS inserted` tells the caller whether
 * the upsert created or replaced, and the reads that decide are one statement
 * each under the lock.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import type { SwipeAction } from '@jeiger/contracts';

import { DatingSwipeRow } from './dating-swipe.entity.js';

export interface SwipeRow {
  readonly actorId: string;
  readonly targetId: string;
  readonly action: SwipeAction;
  readonly createdAt: Date;
  readonly undoneAt: Date | null;
}

/** Most recent rows an export carries. Beyond this it is a data dump, not a record. */
const EXPORT_LIMIT = 5_000;

@Injectable()
export class SwipeStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /** Serialise everything one actor does. Held until the transaction ends. */
  async lockActor(manager: EntityManager, actorId: string): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1::text, 0))`, [actorId]);
  }

  /** Serialise the two directions of one pair. Held until the transaction ends. */
  async lockPair(manager: EntityManager, a: string, b: string): Promise<void> {
    const [first, second] = a < b ? [a, b] : [b, a];
    await manager.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))`,
      [first, second],
    );
  }

  /** The pair's row, undone or not, or `null`. */
  async row(actorId: string, targetId: string, manager?: EntityManager): Promise<SwipeRow | null> {
    const repository = (manager ?? this.dataSource).getRepository(DatingSwipeRow);
    const found = await repository.findOne({ where: { actorId, targetId } });
    return found === null ? null : toRow(found);
  }

  /** The actor's most recent swipe of any kind, undone or not. */
  async latest(actorId: string, manager?: EntityManager): Promise<SwipeRow | null> {
    const repository = (manager ?? this.dataSource).getRepository(DatingSwipeRow);
    const found = await repository.findOne({
      where: { actorId },
      order: { createdAt: 'DESC' },
    });
    return found === null ? null : toRow(found);
  }

  /**
   * Write the swipe: a new row, or the pair's old row taken over (a re-swipe
   * after a backtrack). `inserted` says which. Only ever called after
   * `swipeDecision` answered `write`, under both locks.
   */
  async upsert(
    manager: EntityManager,
    input: { actorId: string; targetId: string; action: SwipeAction; at: Date },
  ): Promise<{ row: SwipeRow; inserted: boolean }> {
    const rows = await manager.query<
      {
        actor_id: string;
        target_id: string;
        action: SwipeAction;
        created_at: Date;
        undone_at: Date | null;
        inserted: boolean;
      }[]
    >(
      `INSERT INTO dating_swipes (actor_id, target_id, action, created_at, undone_at)
       VALUES ($1, $2, $3, $4, NULL)
       ON CONFLICT (actor_id, target_id) DO UPDATE
         SET action = EXCLUDED.action, created_at = EXCLUDED.created_at, undone_at = NULL
       RETURNING actor_id, target_id, action, created_at, undone_at, (xmax = 0) AS inserted`,
      [input.actorId, input.targetId, input.action, input.at],
    );
    const written = rows[0];
    if (written === undefined) throw new Error('dating_swipes upsert returned no row');
    return {
      row: {
        actorId: written.actor_id,
        targetId: written.target_id,
        action: written.action,
        createdAt: written.created_at,
        undoneAt: written.undone_at,
      },
      inserted: written.inserted,
    };
  }

  /** Mark a live pass undone. Only ever called after `backtrackDecision` answered `undo`. */
  async undo(
    manager: EntityManager,
    input: { actorId: string; targetId: string; at: Date },
  ): Promise<SwipeRow> {
    // Wrapped in a CTE: an `UPDATE … RETURNING` through `manager.query` hands
    // back `[rows, affected]` (the P50 rule).
    const rows = await manager.query<
      {
        actor_id: string;
        target_id: string;
        action: SwipeAction;
        created_at: Date;
        undone_at: Date;
      }[]
    >(
      `WITH undone AS (
         UPDATE dating_swipes SET undone_at = $3
          WHERE actor_id = $1 AND target_id = $2 AND action = 'pass' AND undone_at IS NULL
          RETURNING actor_id, target_id, action, created_at, undone_at
       )
       SELECT * FROM undone`,
      [input.actorId, input.targetId, input.at],
    );
    const written = rows[0];
    if (written === undefined) throw new Error('dating_swipes undo matched no live pass');
    return {
      actorId: written.actor_id,
      targetId: written.target_id,
      action: written.action,
      createdAt: written.created_at,
      undoneAt: written.undone_at,
    };
  }

  /** Does `actorId` hold a live like on `targetId`? */
  async hasLiveLike(actorId: string, targetId: string, manager?: EntityManager): Promise<boolean> {
    const rows = await (manager ?? this.dataSource).query<{ one: number }[]>(
      `SELECT 1 AS one FROM dating_swipes
        WHERE actor_id = $1 AND target_id = $2 AND action = 'like' AND undone_at IS NULL`,
      [actorId, targetId],
    );
    return rows.length > 0;
  }

  /** Both directions hold a live like. */
  async isMutualLike(a: string, b: string): Promise<boolean> {
    const rows = await this.dataSource.query<{ n: string }[]>(
      `SELECT count(*)::text AS n FROM dating_swipes
        WHERE action = 'like' AND undone_at IS NULL
          AND ((actor_id = $1 AND target_id = $2) OR (actor_id = $2 AND target_id = $1))`,
      [a, b],
    );
    return rows[0]?.n === '2';
  }

  /** Everyone this actor has a live swipe on, either kind — the feed's exclusion. */
  async liveTargetsOf(actorId: string): Promise<readonly string[]> {
    const rows = await this.dataSource.query<{ target_id: string }[]>(
      `SELECT target_id FROM dating_swipes WHERE actor_id = $1 AND undone_at IS NULL`,
      [actorId],
    );
    return rows.map((row) => row.target_id);
  }

  /** The subset of `candidateIds` holding a live like on `targetId`. */
  async likersAmong(targetId: string, candidateIds: readonly string[]): Promise<Set<string>> {
    if (candidateIds.length === 0) return new Set();
    const rows = await this.dataSource.query<{ actor_id: string }[]>(
      `SELECT actor_id FROM dating_swipes
        WHERE target_id = $1 AND actor_id = ANY($2::uuid[])
          AND action = 'like' AND undone_at IS NULL`,
      [targetId, [...candidateIds]],
    );
    return new Set(rows.map((row) => row.actor_id));
  }

  /** `AUTH-6`: both directions, counted per direction for the receipt. */
  async eraseFor(userId: string): Promise<{ asActor: number; asTarget: number }> {
    const repository = this.dataSource.getRepository(DatingSwipeRow);
    const asActor = await repository.delete({ actorId: userId });
    const asTarget = await repository.delete({ targetId: userId });
    return { asActor: asActor.affected ?? 0, asTarget: asTarget.affected ?? 0 };
  }

  /** `AUTH-6`: the person's own swipes — never who swiped on them. */
  async exportFor(userId: string): Promise<SwipeRow[]> {
    const rows = await this.dataSource.getRepository(DatingSwipeRow).find({
      where: { actorId: userId },
      order: { createdAt: 'DESC' },
      take: EXPORT_LIMIT,
    });
    return rows.map(toRow);
  }
}

function toRow(row: DatingSwipeRow): SwipeRow {
  return {
    actorId: row.actorId,
    targetId: row.targetId,
    action: row.action,
    createdAt: row.createdAt,
    undoneAt: row.undoneAt,
  };
}
