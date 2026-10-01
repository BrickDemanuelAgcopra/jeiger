/**
 * `organizer_broadcasts` and `organizer_broadcast_recipients` — the only code
 * that reads or writes them (P88a; the migration
 * `CreateOrganizerBroadcasts1789007700000` carries the argument).
 *
 * Parameterized SQL through `manager.query`. Every `UPDATE … RETURNING` is
 * wrapped in a CTE, because through `manager.query` it returns
 * `[rows, affected]` rather than the rows (P50, P58, P86b).
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  BroadcastAudienceKind,
  BroadcastStatus,
  BroadcastSubjectType,
  BroadcastTracking,
  SegmentRule,
} from '@jeiger/contracts';
import { DataSource, type EntityManager } from 'typeorm';

export interface BroadcastRecord {
  readonly id: string;
  readonly subjectType: BroadcastSubjectType;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly senderUserId: string;
  readonly senderName: string;
  readonly audienceKind: BroadcastAudienceKind;
  readonly customUserIds: readonly string[] | null;
  /**
   * A campaign's saved segment (P100e): its id while the segment exists, and
   * its rules **as they were when it was sent** — an edit afterwards changes
   * the next campaign, not one already fanning out.
   */
  readonly segmentId: string | null;
  readonly segmentRules: readonly SegmentRule[] | null;
  readonly title: string;
  readonly body: string;
  readonly status: BroadcastStatus;
  readonly targetedCount: number;
  readonly pageCount: number;
  readonly createdAt: Date;
  readonly completedAt: Date | null;
}

export interface NewBroadcast {
  readonly subjectType: BroadcastSubjectType;
  readonly subjectId: string;
  readonly subjectName: string;
  readonly senderUserId: string;
  readonly senderName: string;
  readonly audienceKind: BroadcastAudienceKind;
  readonly customUserIds: readonly string[] | null;
  readonly segmentId: string | null;
  readonly segmentRules: readonly SegmentRule[] | null;
  readonly title: string;
  readonly body: string;
  readonly targetedCount: number;
}

interface BroadcastSqlRow {
  id: string;
  subject_type: BroadcastSubjectType;
  subject_id: string;
  subject_name: string;
  sender_user_id: string;
  sender_name: string;
  audience_kind: BroadcastAudienceKind;
  custom_user_ids: string[] | null;
  segment_id: string | null;
  segment_rules: SegmentRule[] | null;
  title: string;
  body: string;
  status: BroadcastStatus;
  targeted_count: number;
  page_count: number;
  created_at: Date;
  completed_at: Date | null;
}

const COLUMNS = `id, subject_type, subject_id, subject_name, sender_user_id, sender_name,
  audience_kind, custom_user_ids, segment_id, segment_rules, title, body, status, targeted_count, page_count,
  created_at, completed_at`;

function toRecord(row: BroadcastSqlRow): BroadcastRecord {
  return {
    id: row.id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    subjectName: row.subject_name,
    senderUserId: row.sender_user_id,
    senderName: row.sender_name,
    audienceKind: row.audience_kind,
    customUserIds: row.custom_user_ids,
    segmentId: row.segment_id,
    segmentRules: row.segment_rules,
    title: row.title,
    body: row.body,
    status: row.status,
    targetedCount: Number(row.targeted_count),
    pageCount: Number(row.page_count),
    createdAt: new Date(row.created_at),
    completedAt: row.completed_at === null ? null : new Date(row.completed_at),
  };
}

/**
 * The advisory-lock key for a throttle scope. `hashtextextended` over a
 * namespaced string, so a sender's lock and a subject's lock can never be the
 * same number by accident (CLAUDE.md: "a rule that sums across rows").
 */
function lockKey(scope: string): string {
  return `broadcast:${scope}`;
}

@Injectable()
export class BroadcastStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  /**
   * Take the throttle locks for one send: the sender's, then the subject's.
   * Always in that order, so two sends that share either never deadlock.
   */
  async lockForThrottle(
    senderUserId: string,
    subjectType: BroadcastSubjectType,
    subjectId: string,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      lockKey(`sender:${senderUserId}`),
    ]);
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      lockKey(`subject:${subjectType}:${subjectId}`),
    ]);
  }

  /** When this subject's broadcasts since `since` were sent, for the throttle. */
  async subjectSentSince(
    subjectType: BroadcastSubjectType,
    subjectId: string,
    since: Date,
    manager: EntityManager,
  ): Promise<Date[]> {
    const rows = (await manager.query(
      `SELECT created_at FROM organizer_broadcasts
        WHERE subject_type = $1 AND subject_id = $2 AND created_at > $3`,
      [subjectType, subjectId, since],
    )) as { created_at: Date }[];
    return rows.map((row) => new Date(row.created_at));
  }

  /** When this sender's broadcasts since `since` were sent, for the throttle. */
  async senderSentSince(
    senderUserId: string,
    since: Date,
    manager: EntityManager,
  ): Promise<Date[]> {
    const rows = (await manager.query(
      `SELECT created_at FROM organizer_broadcasts
        WHERE sender_user_id = $1 AND created_at > $2`,
      [senderUserId, since],
    )) as { created_at: Date }[];
    return rows.map((row) => new Date(row.created_at));
  }

  /**
   * Write a new broadcast. `createdAt` is the service's `now`, not the
   * database's: the throttle decided against that instant, and the row must
   * count against the next decision from the same one.
   */
  async insert(
    row: NewBroadcast,
    createdAt: Date,
    manager: EntityManager,
  ): Promise<BroadcastRecord> {
    const rows = (await manager.query(
      `INSERT INTO organizer_broadcasts
         (subject_type, subject_id, subject_name, sender_user_id, sender_name, audience_kind,
          custom_user_ids, segment_id, segment_rules, title, body, targeted_count,
          created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8, $9::jsonb, $10, $11, $12, $13, $13)
       RETURNING ${COLUMNS}`,
      [
        row.subjectType,
        row.subjectId,
        row.subjectName,
        row.senderUserId,
        row.senderName,
        row.audienceKind,
        row.customUserIds === null ? null : [...row.customUserIds],
        row.segmentId,
        row.segmentRules === null ? null : JSON.stringify(row.segmentRules),
        row.title,
        row.body,
        row.targetedCount,
        createdAt,
      ],
    )) as BroadcastSqlRow[];
    return toRecord(rows[0] as BroadcastSqlRow);
  }

  async findById(id: string, manager?: EntityManager): Promise<BroadcastRecord | undefined> {
    const rows = (await this.manager(manager).query(
      `SELECT ${COLUMNS} FROM organizer_broadcasts WHERE id = $1`,
      [id],
    )) as BroadcastSqlRow[];
    return rows[0] === undefined ? undefined : toRecord(rows[0]);
  }

  /** The row, locked for the fan-out page that is about to act on it. */
  async lockById(id: string, manager: EntityManager): Promise<BroadcastRecord | undefined> {
    const rows = (await manager.query(
      `SELECT ${COLUMNS} FROM organizer_broadcasts WHERE id = $1 FOR UPDATE`,
      [id],
    )) as BroadcastSqlRow[];
    return rows[0] === undefined ? undefined : toRecord(rows[0]);
  }

  /** A subject's broadcasts, newest first. */
  async listForSubject(
    subjectType: BroadcastSubjectType,
    subjectId: string,
    limit: number,
  ): Promise<BroadcastRecord[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${COLUMNS} FROM organizer_broadcasts
        WHERE subject_type = $1 AND subject_id = $2
        ORDER BY created_at DESC, id DESC
        LIMIT $3`,
      [subjectType, subjectId, limit],
    )) as BroadcastSqlRow[];
    return rows.map(toRecord);
  }

  /**
   * Record one page of recipients. `ON CONFLICT DO NOTHING` on the primary key
   * is what makes a redelivered page harmless; the ids it returns are the
   * people this call actually added.
   */
  async addRecipients(
    broadcastId: string,
    userIds: readonly string[],
    pageNo: number,
    manager: EntityManager,
  ): Promise<string[]> {
    if (userIds.length === 0) return [];
    const rows = (await manager.query(
      `INSERT INTO organizer_broadcast_recipients (broadcast_id, user_id, page_no)
       SELECT $1, recipient, $3 FROM unnest($2::uuid[]) AS recipient
       ON CONFLICT (broadcast_id, user_id) DO NOTHING
       RETURNING user_id`,
      [broadcastId, [...userIds], pageNo],
    )) as { user_id: string }[];
    return rows.map((row) => row.user_id);
  }

  /** Mark one page sent: `sending`, and the page count raised to cover it. */
  async markPageSent(broadcastId: string, pageNo: number, manager: EntityManager): Promise<void> {
    await manager.query(
      `UPDATE organizer_broadcasts
          SET status = CASE WHEN status = 'queued' THEN 'sending' ELSE status END,
              page_count = GREATEST(page_count, $2 + 1),
              updated_at = now()
        WHERE id = $1`,
      [broadcastId, pageNo],
    );
  }

  /**
   * Finish a broadcast, once. The CTE is the conditional update: a sweep, a
   * redelivery and a second worker reduce to "exactly one matched" (P82a).
   */
  async complete(
    broadcastId: string,
    status: Extract<BroadcastStatus, 'sent' | 'failed'>,
    at: Date,
    manager?: EntityManager,
  ): Promise<boolean> {
    const rows = (await this.manager(manager).query(
      `WITH finished AS (
         UPDATE organizer_broadcasts
            SET status = $2, completed_at = $3, updated_at = now()
          WHERE id = $1 AND status IN ('queued', 'sending')
          RETURNING id
       )
       SELECT id FROM finished`,
      [broadcastId, status, at],
    )) as { id: string }[];
    return rows.length === 1;
  }

  /** Whether this account was sent this broadcast. */
  async isRecipient(broadcastId: string, userId: string): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `SELECT 1 FROM organizer_broadcast_recipients WHERE broadcast_id = $1 AND user_id = $2`,
      [broadcastId, userId],
    )) as unknown[];
    return rows.length === 1;
  }

  /** The first open, written once. */
  async markOpened(broadcastId: string, userId: string, at: Date): Promise<void> {
    await this.dataSource.query(
      `UPDATE organizer_broadcast_recipients
          SET opened_at = $3
        WHERE broadcast_id = $1 AND user_id = $2 AND opened_at IS NULL`,
      [broadcastId, userId, at],
    );
  }

  /**
   * The campaign figures for some broadcasts, recomputed from rows.
   *
   * The in-app copy is found by its deep link rather than by notification id:
   * `trigger` mints a fresh id on every call, so a fan-out page retried after
   * its trigger was accepted would record an id the inbox never saw, while the
   * link — `…/broadcasts/<id>` — is the same however many times the page runs.
   * `inbox_items` is this module's own table.
   */
  async trackingFor(
    broadcasts: readonly BroadcastRecord[],
  ): Promise<Map<string, BroadcastTracking>> {
    const result = new Map<string, BroadcastTracking>();
    if (broadcasts.length === 0) return result;
    const rows = (await this.dataSource.query(
      `SELECT b.id,
              count(r.user_id)::int AS notified,
              count(r.opened_at)::int AS opened,
              count(i.id)::int AS inbox_delivered,
              count(i.read_at)::int AS inbox_read
         FROM organizer_broadcasts b
         LEFT JOIN organizer_broadcast_recipients r ON r.broadcast_id = b.id
         LEFT JOIN LATERAL (
           SELECT item.id, item.read_at
             FROM inbox_items item
            WHERE item.user_id = r.user_id
              AND item.template_key = 'events.organizer_broadcast'
              AND item.link_web LIKE '%/broadcasts/' || b.id::text
            ORDER BY item.created_at
            LIMIT 1
         ) i ON true
        WHERE b.id = ANY($1::uuid[])
        GROUP BY b.id`,
      [broadcasts.map((broadcast) => broadcast.id)],
    )) as {
      id: string;
      notified: number;
      opened: number;
      inbox_delivered: number;
      inbox_read: number;
    }[];
    const byId = new Map(rows.map((row) => [row.id, row]));
    for (const broadcast of broadcasts) {
      const row = byId.get(broadcast.id);
      result.set(broadcast.id, {
        targeted: broadcast.targetedCount,
        notified: Number(row?.notified ?? 0),
        inboxDelivered: Number(row?.inbox_delivered ?? 0),
        inboxRead: Number(row?.inbox_read ?? 0),
        opened: Number(row?.opened ?? 0),
      });
    }
    return result;
  }

  /*
   * ------------------------------------------------------------ data rights
   */

  /**
   * Erase an account: every broadcast it **sent** (the words are its own, and
   * the recipient rows cascade), and every row saying it **received** one. The
   * in-app copies in other people's inboxes are theirs, and the notification
   * module's own contributor erases an account's inbox.
   */
  async erase(userId: string, manager: EntityManager): Promise<number> {
    const sent = (await manager.query(
      `WITH gone AS (DELETE FROM organizer_broadcasts WHERE sender_user_id = $1 RETURNING id)
       SELECT count(*)::int AS n FROM gone`,
      [userId],
    )) as { n: number }[];
    const received = (await manager.query(
      `WITH gone AS (DELETE FROM organizer_broadcast_recipients WHERE user_id = $1 RETURNING 1)
       SELECT count(*)::int AS n FROM gone`,
      [userId],
    )) as { n: number }[];
    return Number(sent[0]?.n ?? 0) + Number(received[0]?.n ?? 0);
  }

  async sentBy(userId: string): Promise<BroadcastRecord[]> {
    const rows = (await this.dataSource.query(
      `SELECT ${COLUMNS} FROM organizer_broadcasts WHERE sender_user_id = $1 ORDER BY created_at`,
      [userId],
    )) as BroadcastSqlRow[];
    return rows.map(toRecord);
  }

  async receivedBy(
    userId: string,
  ): Promise<{ broadcastId: string; receivedAt: Date; openedAt: Date | null }[]> {
    const rows = (await this.dataSource.query(
      `SELECT broadcast_id, created_at, opened_at FROM organizer_broadcast_recipients
        WHERE user_id = $1 ORDER BY created_at`,
      [userId],
    )) as { broadcast_id: string; created_at: Date; opened_at: Date | null }[];
    return rows.map((row) => ({
      broadcastId: row.broadcast_id,
      receivedAt: new Date(row.created_at),
      openedAt: row.opened_at === null ? null : new Date(row.opened_at),
    }));
  }
}
