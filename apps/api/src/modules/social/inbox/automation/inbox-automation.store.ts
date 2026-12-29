/**
 * What inbox automation keeps (TASK-332 · `INB-2`): a business's settings and
 * saved replies, what a thread has already been told, and the follow-ups
 * waiting to be sent. Raw SQL over its four tables.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  EMPTY_INBOX_AUTOMATION,
  InboxAutomationWriteSchema,
  type InboxAutomationWrite,
  type InboxFollowUpStop,
} from '@jeiger/contracts';
import { DataSource } from 'typeorm';

export interface SavedReplyRow {
  readonly id: string;
  readonly title: string;
  readonly body: string;
  readonly updatedAt: Date;
}

export interface ThreadActivityRow {
  readonly conversationId: string;
  readonly businessId: string;
  readonly customerLastAt: Date | null;
  readonly businessLastAt: Date | null;
  /** The customer's newest booking with the business that an event told the inbox of. */
  readonly customerBookedAt: Date | null;
  readonly optedOutAt: Date | null;
  readonly instantSentAt: Date | null;
  readonly awaySentAt: Date | null;
}

export interface FollowUpRow {
  readonly id: string;
  readonly conversationId: string;
  readonly businessId: string;
  readonly step: number;
  readonly body: string;
  readonly anchorAt: Date;
  readonly dueAt: Date;
}

const ACTIVITY = `
  conversation_id  AS "conversationId",
  business_id      AS "businessId",
  customer_last_at AS "customerLastAt",
  business_last_at AS "businessLastAt",
  customer_booked_at AS "customerBookedAt",
  opted_out_at     AS "optedOutAt",
  instant_sent_at  AS "instantSentAt",
  away_sent_at     AS "awaySentAt"`;

@Injectable()
export class InboxAutomationStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  /* ------------------------------------------------------------- settings */

  /** A business's settings; one that has saved nothing has everything off. */
  async settingsOf(businessId: string): Promise<InboxAutomationWrite> {
    const rows = await this.dataSource.query<{ settings: unknown }[]>(
      `SELECT settings FROM inbox_automation WHERE business_id = $1`,
      [businessId],
    );
    const parsed = InboxAutomationWriteSchema.safeParse(rows[0]?.settings);
    // A stored row this release cannot read is treated as off, never as a crash.
    return parsed.success ? parsed.data : EMPTY_INBOX_AUTOMATION;
  }

  async saveSettings(
    businessId: string,
    settings: InboxAutomationWrite,
    actorId: string,
  ): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO inbox_automation (business_id, settings, updated_by)
       VALUES ($1, $2::jsonb, $3)
       ON CONFLICT (business_id)
       DO UPDATE SET settings = EXCLUDED.settings, updated_by = EXCLUDED.updated_by,
                     updated_at = now()`,
      [businessId, JSON.stringify(settings), actorId],
    );
  }

  /* -------------------------------------------------------- saved replies */

  listReplies(businessId: string): Promise<SavedReplyRow[]> {
    return this.dataSource.query(
      `SELECT id, title, body, updated_at AS "updatedAt"
         FROM inbox_saved_replies WHERE business_id = $1 ORDER BY lower(title), id`,
      [businessId],
    );
  }

  async countReplies(businessId: string): Promise<number> {
    const rows = await this.dataSource.query<{ n: number }[]>(
      `SELECT count(*)::int AS n FROM inbox_saved_replies WHERE business_id = $1`,
      [businessId],
    );
    return rows[0]?.n ?? 0;
  }

  async insertReply(
    businessId: string,
    reply: { readonly title: string; readonly body: string },
    actorId: string,
  ): Promise<SavedReplyRow> {
    const rows = (await this.dataSource.query(
      `INSERT INTO inbox_saved_replies (business_id, title, body, created_by)
       VALUES ($1, $2, $3, $4)
       RETURNING id, title, body, updated_at AS "updatedAt"`,
      [businessId, reply.title, reply.body, actorId],
    )) as SavedReplyRow[];
    return rows[0] as SavedReplyRow;
  }

  /** `null` when the reply is not this business's. A CTE: a bare `UPDATE … RETURNING` answers `[rows, count]`. */
  async updateReply(
    businessId: string,
    replyId: string,
    reply: { readonly title: string; readonly body: string },
  ): Promise<SavedReplyRow | null> {
    const rows = (await this.dataSource.query(
      `WITH moved AS (
         UPDATE inbox_saved_replies SET title = $3, body = $4, updated_at = now()
          WHERE id = $2 AND business_id = $1
         RETURNING id, title, body, updated_at AS "updatedAt"
       )
       SELECT * FROM moved`,
      [businessId, replyId, reply.title, reply.body],
    )) as SavedReplyRow[];
    return rows[0] ?? null;
  }

  async deleteReply(businessId: string, replyId: string): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `WITH gone AS (
         DELETE FROM inbox_saved_replies WHERE id = $2 AND business_id = $1 RETURNING id
       )
       SELECT id FROM gone`,
      [businessId, replyId],
    )) as { id: string }[];
    return rows.length > 0;
  }

  /* ------------------------------------------------------ thread activity */

  /**
   * Record that one side wrote, and answer the thread's state **as it was
   * before** — so the caller can tell a customer's first message from a later
   * one. `GREATEST` keeps a redelivered or out-of-order event from moving a
   * clock backwards.
   */
  async recordMessage(input: {
    readonly conversationId: string;
    readonly businessId: string;
    readonly side: 'customer' | 'business';
    readonly at: Date;
    readonly optOut: boolean;
  }): Promise<ThreadActivityRow | null> {
    const rows = (await this.dataSource.query(
      `WITH prior AS (
         SELECT ${ACTIVITY} FROM inbox_thread_activity WHERE conversation_id = $1
       ), written AS (
         INSERT INTO inbox_thread_activity
           (conversation_id, business_id, customer_last_at, business_last_at, opted_out_at)
         VALUES ($1, $2,
                 CASE WHEN $3 = 'customer' THEN $4::timestamptz END,
                 CASE WHEN $3 = 'business' THEN $4::timestamptz END,
                 CASE WHEN $5::boolean THEN $4::timestamptz END)
         ON CONFLICT (conversation_id) DO UPDATE SET
           customer_last_at = CASE WHEN $3 = 'customer'
             THEN GREATEST(inbox_thread_activity.customer_last_at, EXCLUDED.customer_last_at)
             ELSE inbox_thread_activity.customer_last_at END,
           business_last_at = CASE WHEN $3 = 'business'
             THEN GREATEST(inbox_thread_activity.business_last_at, EXCLUDED.business_last_at)
             ELSE inbox_thread_activity.business_last_at END,
           opted_out_at = COALESCE(inbox_thread_activity.opted_out_at, EXCLUDED.opted_out_at),
           updated_at = now()
         RETURNING conversation_id
       )
       SELECT prior.* FROM written LEFT JOIN prior ON true`,
      [input.conversationId, input.businessId, input.side, input.at, input.optOut],
    )) as (ThreadActivityRow | { conversationId: null })[];
    const before = rows[0];
    return before === undefined || before.conversationId === null
      ? null
      : (before as ThreadActivityRow);
  }

  /**
   * Record that the customer of these threads booked with the business
   * (TASK-332). Only a thread the automation already knows has a row to stamp,
   * and only such a thread can have a follow-up waiting. `GREATEST` keeps a
   * redelivered or late event from moving the clock backwards.
   */
  async recordBooking(conversationIds: readonly string[], at: Date): Promise<void> {
    if (conversationIds.length === 0) return;
    await this.dataSource.query(
      `UPDATE inbox_thread_activity
          SET customer_booked_at = GREATEST(customer_booked_at, $2::timestamptz),
              updated_at = now()
        WHERE conversation_id = ANY($1::uuid[])`,
      [[...conversationIds], at],
    );
  }

  async activityOf(conversationId: string): Promise<ThreadActivityRow | null> {
    const rows = (await this.dataSource.query(
      `SELECT ${ACTIVITY} FROM inbox_thread_activity WHERE conversation_id = $1`,
      [conversationId],
    )) as ThreadActivityRow[];
    return rows[0] ?? null;
  }

  /**
   * Claim the right to write one automatic line: true for the caller that
   * stamped it, false for everybody after. `sinceColumn` bounds "already sent"
   * for the away message, which may be sent again in a later away period.
   */
  async claimLine(
    conversationId: string,
    line: 'instant' | 'away',
    at: Date,
    notSince: Date | null,
  ): Promise<boolean> {
    const column = line === 'instant' ? 'instant_sent_at' : 'away_sent_at';
    const rows = (await this.dataSource.query(
      `WITH claimed AS (
         UPDATE inbox_thread_activity SET ${column} = $2, updated_at = now()
          WHERE conversation_id = $1
            AND (${column} IS NULL OR ($3::timestamptz IS NOT NULL AND ${column} < $3))
         RETURNING conversation_id
       )
       SELECT conversation_id FROM claimed`,
      [conversationId, at, notSince],
    )) as unknown[];
    return rows.length > 0;
  }

  /* ----------------------------------------------------------- follow-ups */

  /** Schedule a sequence after one business message. A redelivered event schedules nothing more. */
  async scheduleFollowUps(
    rows: readonly {
      readonly conversationId: string;
      readonly businessId: string;
      readonly step: number;
      readonly body: string;
      readonly anchorAt: Date;
      readonly dueAt: Date;
    }[],
  ): Promise<void> {
    await Promise.all(
      rows.map((row) =>
        this.dataSource.query(
          `INSERT INTO inbox_follow_ups (conversation_id, business_id, step, body, anchor_at, due_at)
           VALUES ($1, $2, $3, $4, $5, $6)
           ON CONFLICT ON CONSTRAINT inbox_follow_ups_once DO NOTHING`,
          [row.conversationId, row.businessId, row.step, row.body, row.anchorAt, row.dueAt],
        ),
      ),
    );
  }

  /** Stop every waiting follow-up in a thread, with the reason. */
  async stopPending(
    conversationId: string,
    reason: InboxFollowUpStop,
    before?: Date,
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE inbox_follow_ups
          SET status = 'stopped', stop_reason = $2, settled_at = now()
        WHERE conversation_id = $1 AND status = 'pending'
          AND ($3::timestamptz IS NULL OR anchor_at < $3)`,
      [conversationId, reason, before ?? null],
    );
  }

  due(now: Date, limit: number): Promise<FollowUpRow[]> {
    return this.dataSource.query(
      `SELECT id, conversation_id AS "conversationId", business_id AS "businessId", step, body,
              anchor_at AS "anchorAt", due_at AS "dueAt"
         FROM inbox_follow_ups
        WHERE status = 'pending' AND due_at <= $1
        ORDER BY due_at, id
        LIMIT $2`,
      [now, limit],
    );
  }

  /**
   * Settle one follow-up: `sent`, or `stopped` with why. Only a row still
   * `pending` moves, so two sweeps cannot both send it; answers whether this
   * caller is the one that moved it.
   */
  async settleFollowUp(id: string, outcome: 'sent' | InboxFollowUpStop): Promise<boolean> {
    const rows = (await this.dataSource.query(
      `WITH moved AS (
         UPDATE inbox_follow_ups
            SET status = CASE WHEN $2 = 'sent' THEN 'sent' ELSE 'stopped' END,
                stop_reason = CASE WHEN $2 = 'sent' THEN NULL ELSE $2 END,
                settled_at = now()
          WHERE id = $1 AND status = 'pending'
         RETURNING id
       )
       SELECT id FROM moved`,
      [id, outcome],
    )) as unknown[];
    return rows.length > 0;
  }
}
