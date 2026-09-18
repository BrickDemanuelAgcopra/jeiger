/**
 * The `dating_visibility` reads and writes (P71 · `DATE-7`; ADR-079).
 *
 * Shared by the two halves of the dating module — `api-core`/`api-worker`
 * (the routes, the engine's read-time filter, the timers) and the indexer
 * (the `snooze` visibility contributor) — through `DatingVisibilityModule`,
 * the `DatingPreferencesModule` arrangement.
 *
 * Every write takes the row `FOR UPDATE` inside the caller's transaction,
 * creating it first when absent (`INSERT … ON CONFLICT DO NOTHING`), so two
 * toggles by one dater serialise and a lapse job re-checks what it was
 * scheduled for against the row it holds.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { snoozeActive } from '@jeiger/contracts';
import { DataSource, In, type EntityManager } from 'typeorm';

import { DatingVisibilityRow } from './dating-visibility.entity.js';

/** One dater's modes as the rules read them; the absent row is all-off. */
export interface DatingVisibilityState {
  readonly userId: string;
  readonly snoozedAt: Date | null;
  readonly snoozeUntil: Date | null;
  readonly snoozeStatusKey: string | null;
  readonly incognito: boolean;
}

export function emptyVisibility(userId: string): DatingVisibilityState {
  return { userId, snoozedAt: null, snoozeUntil: null, snoozeStatusKey: null, incognito: false };
}

@Injectable()
export class DatingVisibilityStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  async find(userId: string): Promise<DatingVisibilityState> {
    const row = await this.dataSource.getRepository(DatingVisibilityRow).findOne({
      where: { userId },
    });
    return row === null ? emptyVisibility(userId) : toState(row);
  }

  /** Rows for a batch; a dater with no row is absent (all-off). */
  async findMany(userIds: readonly string[]): Promise<ReadonlyMap<string, DatingVisibilityState>> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return new Map();
    const rows = await this.dataSource.getRepository(DatingVisibilityRow).find({
      where: { userId: In(distinct) },
    });
    return new Map(rows.map((row) => [row.userId, toState(row)]));
  }

  /**
   * Of these ids, who is snoozed at `now` and who is incognito — the two
   * sets the candidate engine filters on. One indexed query per page.
   */
  async hiddenCandidatesAmong(
    userIds: readonly string[],
    now: Date,
  ): Promise<{ readonly snoozed: ReadonlySet<string>; readonly incognito: ReadonlySet<string> }> {
    const distinct = [...new Set(userIds)];
    if (distinct.length === 0) return { snoozed: new Set(), incognito: new Set() };
    const rows: {
      user_id: string;
      snoozed_at: Date | null;
      snooze_until: Date | null;
      incognito: boolean;
    }[] = await this.dataSource.query(
      `SELECT user_id, snoozed_at, snooze_until, incognito
           FROM dating_visibility
          WHERE user_id = ANY($1::uuid[])
            AND (snoozed_at IS NOT NULL OR incognito)`,
      [distinct],
    );
    const snoozed = new Set<string>();
    const incognito = new Set<string>();
    for (const row of rows) {
      if (snoozeActive({ snoozedAt: row.snoozed_at, snoozeUntil: row.snooze_until }, now)) {
        snoozed.add(row.user_id);
      }
      if (row.incognito) incognito.add(row.user_id);
    }
    return { snoozed, incognito };
  }

  /** The row under `FOR UPDATE`, created all-off when absent. */
  async lock(manager: EntityManager, userId: string): Promise<DatingVisibilityState> {
    await manager.query(
      `INSERT INTO dating_visibility (user_id) VALUES ($1) ON CONFLICT (user_id) DO NOTHING`,
      [userId],
    );
    const row = await manager
      .getRepository(DatingVisibilityRow)
      .createQueryBuilder('v')
      .setLock('pessimistic_write')
      .where('v.user_id = :userId', { userId })
      .getOneOrFail();
    return toState(row);
  }

  async setSnooze(
    manager: EntityManager,
    userId: string,
    snooze: { readonly at: Date; readonly until: Date | null; readonly statusKey: string | null },
  ): Promise<void> {
    await manager
      .getRepository(DatingVisibilityRow)
      .update(
        { userId },
        { snoozedAt: snooze.at, snoozeUntil: snooze.until, snoozeStatusKey: snooze.statusKey },
      );
  }

  async clearSnooze(manager: EntityManager, userId: string): Promise<void> {
    await manager
      .getRepository(DatingVisibilityRow)
      .update({ userId }, { snoozedAt: null, snoozeUntil: null, snoozeStatusKey: null });
  }

  async setIncognito(manager: EntityManager, userId: string, incognito: boolean): Promise<void> {
    await manager.getRepository(DatingVisibilityRow).update({ userId }, { incognito });
  }

  /** `AUTH-6` erasure. */
  async deleteFor(userId: string): Promise<number> {
    const result = await this.dataSource.getRepository(DatingVisibilityRow).delete({ userId });
    return result.affected ?? 0;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }
}

function toState(row: DatingVisibilityRow): DatingVisibilityState {
  return {
    userId: row.userId,
    snoozedAt: row.snoozedAt,
    snoozeUntil: row.snoozeUntil,
    snoozeStatusKey: row.snoozeStatusKey,
    incognito: row.incognito,
  };
}
