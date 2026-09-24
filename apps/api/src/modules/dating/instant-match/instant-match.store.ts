/**
 * `event_dating_codes`, read and written (P87c · `EVT-10`; ADR-108 §3).
 *
 * Two writes and they are both conditional:
 *
 * - **`mint`** is an upsert on `(event_id, user_id)`, so asking for a code
 *   replaces whatever that person was showing — ADR-054's rotation, which is
 *   what makes a screenshot somebody kept stop working.
 * - **`claim`** is `UPDATE … WHERE used_at IS NULL RETURNING`, wrapped in a
 *   CTE because `manager.query` hands back `[rows, affected]` otherwise
 *   (P50's rule), and run **inside the transaction that inserts the match**.
 *   That is the whole of the single-use guarantee: two people presenting one
 *   code serialise on this row, and the second matches nothing.
 *
 * The lookup is scoped to its event: a real code presented under another
 * event's id is a forged code (ADR-054), and answers the same as one that
 * never existed.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';

import { EventDatingCodeRow } from './event-dating-code.entity.js';

/** One line of `AUTH-6`'s export: a code this account showed, and what became of it. */
export interface DatingCodeExport {
  readonly eventId: string;
  readonly issuedAt: string;
  readonly usedAt: string | null;
}

@Injectable()
export class InstantMatchStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /**
   * Replace this person's code for this event with a freshly minted one, and
   * answer the row. The previous code — spent or not — is gone.
   */
  async mint(
    eventId: string,
    userId: string,
    tokenHash: string,
    now: Date,
  ): Promise<EventDatingCodeRow> {
    const rows = await this.dataSource.query<Record<string, unknown>[]>(
      `WITH minted AS (
         INSERT INTO event_dating_codes (event_id, user_id, token_hash, issued_at)
              VALUES ($1, $2, $3, $4)
         ON CONFLICT ON CONSTRAINT event_dating_codes_owner_key DO UPDATE
                 SET token_hash = EXCLUDED.token_hash,
                     issued_at  = EXCLUDED.issued_at,
                     used_at    = NULL,
                     used_by    = NULL,
                     match_id   = NULL,
                     updated_at = now()
           RETURNING id, event_id, user_id, token_hash, issued_at, used_at, used_by, match_id
       )
       SELECT * FROM minted`,
      [eventId, userId, tokenHash, now],
    );
    const row = rows[0];
    if (row === undefined) throw new Error('the dating code upsert returned no row');
    return this.hydrate(row);
  }

  /** The code a scanned hash names, **on this event**, or `undefined`. */
  async findByHash(
    eventId: string,
    tokenHash: string,
    manager?: EntityManager,
  ): Promise<EventDatingCodeRow | undefined> {
    return (
      (await (manager ?? this.dataSource)
        .getRepository(EventDatingCodeRow)
        .findOne({ where: { eventId, tokenHash } })) ?? undefined
    );
  }

  /** This person's own code for this event, if they have one. */
  async findOwn(eventId: string, userId: string): Promise<EventDatingCodeRow | undefined> {
    return (
      (await this.dataSource
        .getRepository(EventDatingCodeRow)
        .findOne({ where: { eventId, userId } })) ?? undefined
    );
  }

  /**
   * Spend the code, once. Answers whether **this** call spent it — the moment
   * the scan is real, which is why it runs inside the transaction that made
   * the match and why a `false` must roll that transaction back.
   */
  async claim(
    manager: EntityManager,
    codeId: string,
    usedBy: string,
    matchId: string,
    now: Date,
  ): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH claimed AS (
         UPDATE event_dating_codes
            SET used_at = $4, used_by = $2, match_id = $3, updated_at = now()
          WHERE id = $1 AND used_at IS NULL
          RETURNING id
       )
       SELECT id FROM claimed`,
      [codeId, usedBy, matchId, now],
    );
    return rows.length === 1;
  }

  /* ------------------------------------------------------------ AUTH-6 */

  /**
   * Erasure: every code this account showed **and** every code it scanned,
   * deleted — the `matches` arrangement, where a pair row goes when either
   * party does.
   *
   * Forgetting the scanner instead was the first attempt and is wrong twice
   * over. The CHECK pairs the three spent columns, so nulling `used_by` nulls
   * `used_at` with it and the code becomes **unspent** — a copy somebody took
   * of the holder's screen would work again. And what would be left is a row
   * saying "shown, and spent by nobody, for a match that no longer exists",
   * which is not a record of anything the holder could point at.
   */
  async eraseFor(userId: string): Promise<number> {
    const deleted = await this.dataSource
      .getRepository(EventDatingCodeRow)
      .createQueryBuilder()
      .delete()
      .where('user_id = :userId OR used_by = :userId', { userId })
      .execute();
    return deleted.affected ?? 0;
  }

  async exportFor(userId: string): Promise<DatingCodeExport[]> {
    const rows = await this.dataSource.getRepository(EventDatingCodeRow).find({
      where: { userId },
      order: { issuedAt: 'DESC' },
      take: 1_000,
    });
    return rows.map((row) => ({
      eventId: row.eventId,
      issuedAt: row.issuedAt.toISOString(),
      usedAt: row.usedAt?.toISOString() ?? null,
    }));
  }

  /** `manager.query` answers snake-cased columns and strings; the repository shape is what callers read. */
  private hydrate(row: Record<string, unknown>): EventDatingCodeRow {
    const hydrated = new EventDatingCodeRow();
    hydrated.id = String(row['id']);
    hydrated.eventId = String(row['event_id']);
    hydrated.userId = String(row['user_id']);
    hydrated.tokenHash = String(row['token_hash']);
    hydrated.issuedAt = new Date(row['issued_at'] as string);
    hydrated.usedAt = row['used_at'] === null ? null : new Date(row['used_at'] as string);
    hydrated.usedBy = row['used_by'] === null ? null : String(row['used_by']);
    hydrated.matchId = row['match_id'] === null ? null : String(row['match_id']);
    return hydrated;
  }
}
