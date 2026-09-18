/**
 * Every statement that touches `date_shares` and `date_share_contacts` (P69).
 *
 * Bind parameters only, an optional `EntityManager` where a caller writes
 * inside its own transaction, and one rule that shapes most of the methods:
 * **a share is found by its hash, or by its owner and event** — never listed
 * with its contacts' plaintext, which only `DateShareService` opens, and only
 * to send them something.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';

import { DateShareContactRow, DateShareRow } from './date-share.entity.js';

export interface NewDateShareContact {
  readonly name: string;
  readonly emailEncrypted: Buffer | null;
  readonly emailIndex: string | null;
  readonly phoneEncrypted: Buffer | null;
  readonly phoneIndex: string | null;
}

/** A page of the manager's list, newest first. */
export interface DateSharePageRow {
  readonly row: DateShareRow;
  readonly contactCount: number;
}

@Injectable()
export class DateShareStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /**
   * Serialise every mint for one dater and event. The partial unique index
   * is the rule; the lock makes a double tap revoke-then-insert in order
   * rather than fail one request on the index.
   */
  async lockOwner(eventId: string, createdBy: string, manager: EntityManager): Promise<void> {
    await manager.query(
      `SELECT pg_advisory_xact_lock(hashtextextended($1::text || ':' || $2::text, 0))`,
      [eventId, createdBy],
    );
  }

  /** Revoke the owner's live share on this event, if any. Returns its id, or null. */
  async revokeLive(
    eventId: string,
    createdBy: string,
    manager?: EntityManager,
  ): Promise<string | null> {
    const rows = await this.manager(manager).query<{ id: string }[]>(
      `WITH revoked AS (
         UPDATE date_shares
            SET revoked_at = now(), revoked_by = $2, updated_at = now()
          WHERE event_id = $1 AND created_by = $2 AND revoked_at IS NULL
         RETURNING id
       )
       SELECT id FROM revoked`,
      [eventId, createdBy],
    );
    return rows[0]?.id ?? null;
  }

  async insert(
    input: { eventId: string; createdBy: string; tokenHash: string },
    contacts: readonly NewDateShareContact[],
    manager: EntityManager,
  ): Promise<{ share: DateShareRow; contacts: DateShareContactRow[] }> {
    const shares = manager.getRepository(DateShareRow);
    const share = await shares.save(shares.create({ ...input }));
    const repository = manager.getRepository(DateShareContactRow);
    const saved =
      contacts.length === 0
        ? []
        : await repository.save(
            contacts.map((contact) => repository.create({ ...contact, shareId: share.id })),
          );
    return { share, contacts: saved };
  }

  async findByTokenHash(tokenHash: string): Promise<DateShareRow | undefined> {
    return (
      (await this.dataSource.getRepository(DateShareRow).findOne({ where: { tokenHash } })) ??
      undefined
    );
  }

  async findById(id: string, manager?: EntityManager): Promise<DateShareRow | undefined> {
    return (
      (await this.manager(manager).getRepository(DateShareRow).findOne({ where: { id } })) ??
      undefined
    );
  }

  /** The owner's live share on one event. */
  async findLive(eventId: string, createdBy: string): Promise<DateShareRow | undefined> {
    return (
      (await this.dataSource
        .getRepository(DateShareRow)
        .createQueryBuilder('s')
        .where('s.event_id = :eventId', { eventId })
        .andWhere('s.created_by = :createdBy', { createdBy })
        .andWhere('s.revoked_at IS NULL')
        .getOne()) ?? undefined
    );
  }

  /** Every live share on one event — what a change notice fans out over. */
  async liveForEvent(eventId: string): Promise<DateShareRow[]> {
    return this.dataSource
      .getRepository(DateShareRow)
      .createQueryBuilder('s')
      .where('s.event_id = :eventId', { eventId })
      .andWhere('s.revoked_at IS NULL')
      .orderBy('s.created_at', 'ASC')
      .getMany();
  }

  async contactsOf(shareIds: readonly string[]): Promise<DateShareContactRow[]> {
    if (shareIds.length === 0) return [];
    return this.dataSource
      .getRepository(DateShareContactRow)
      .createQueryBuilder('c')
      .where('c.share_id IN (:...shareIds)', { shareIds: [...shareIds] })
      .orderBy('c.created_at', 'ASC')
      .addOrderBy('c.id', 'ASC')
      .getMany();
  }

  /** Best effort: a view that could not be counted is still a view shown. */
  async recordView(id: string): Promise<void> {
    await this.dataSource.query(
      `UPDATE date_shares SET view_count = view_count + 1, last_viewed_at = now() WHERE id = $1`,
      [id],
    );
  }

  /** The manager's revoke. Conditional, so a second revoke reports nothing changed. */
  async revokeByAdmin(
    id: string,
    adminId: string,
    reason: string,
    manager: EntityManager,
  ): Promise<boolean> {
    const rows = await manager.query<{ id: string }[]>(
      `WITH revoked AS (
         UPDATE date_shares
            SET revoked_at = now(), revoked_by = $2, revoked_by_admin = true,
                revoke_reason = $3, updated_at = now()
          WHERE id = $1 AND revoked_at IS NULL
         RETURNING id
       )
       SELECT id FROM revoked`,
      [id, adminId, reason],
    );
    return rows.length === 1;
  }

  /** The manager's list: newest first, keyset-paged on `(created_at, id)`. */
  async page(
    after: { createdAt: Date; id: string } | null,
    limit: number,
  ): Promise<DateSharePageRow[]> {
    // Milliseconds, because the cursor carries an ISO string: comparing the
    // stored microseconds against it would skip rows written in the same ms.
    const at = `date_trunc('milliseconds', s.created_at)`;
    const builder = this.dataSource
      .getRepository(DateShareRow)
      .createQueryBuilder('s')
      .orderBy(at, 'DESC')
      .addOrderBy('s.id', 'DESC')
      .limit(limit);
    if (after !== null) {
      builder.where(`(${at}, s.id) < (:createdAt, CAST(:id AS uuid))`, {
        createdAt: after.createdAt,
        id: after.id,
      });
    }
    const rows = await builder.getMany();
    const counts = await this.contactCounts(rows.map((row) => row.id));
    return rows.map((row) => ({ row, contactCount: counts.get(row.id) ?? 0 }));
  }

  async counts(): Promise<{ active: number; revoked: number }> {
    const [row] = await this.dataSource.query<{ active: number; revoked: number }[]>(
      `SELECT count(*) FILTER (WHERE revoked_at IS NULL)::int AS active,
              count(*) FILTER (WHERE revoked_at IS NOT NULL)::int AS revoked
         FROM date_shares`,
    );
    return { active: row?.active ?? 0, revoked: row?.revoked ?? 0 };
  }

  /* ------------------------------------------------------------ AUTH-6 */

  /** Every share this person minted, oldest first, with its contacts. */
  async exportFor(
    userId: string,
  ): Promise<{ share: DateShareRow; contacts: DateShareContactRow[] }[]> {
    const shares = await this.dataSource
      .getRepository(DateShareRow)
      .find({ where: { createdBy: userId }, order: { createdAt: 'ASC' } });
    const contacts = await this.contactsOf(shares.map((share) => share.id));
    return shares.map((share) => ({
      share,
      contacts: contacts.filter((contact) => contact.shareId === share.id),
    }));
  }

  /** Erase this person's shares; their contacts go with them (`ON DELETE CASCADE`). */
  async eraseFor(
    userId: string,
    manager?: EntityManager,
  ): Promise<{ shares: number; contacts: number }> {
    const target = this.manager(manager);
    const [counted] = await target.query<{ count: number }[]>(
      `SELECT count(*)::int AS count
         FROM date_share_contacts c JOIN date_shares s ON s.id = c.share_id
        WHERE s.created_by = $1`,
      [userId],
    );
    const result = await target.getRepository(DateShareRow).delete({ createdBy: userId });
    return { shares: result.affected ?? 0, contacts: counted?.count ?? 0 };
  }

  private async contactCounts(shareIds: readonly string[]): Promise<Map<string, number>> {
    if (shareIds.length === 0) return new Map();
    const rows = await this.dataSource.query<{ share_id: string; count: number }[]>(
      `SELECT share_id, count(*)::int AS count
         FROM date_share_contacts WHERE share_id = ANY($1::uuid[]) GROUP BY share_id`,
      [[...shareIds]],
    );
    return new Map(rows.map((row) => [row.share_id, row.count]));
  }
}
