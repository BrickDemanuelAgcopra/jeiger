/**
 * The email advertising tables (P106e · `MON-3`; ADR-166 §4): `email_ad_slots`,
 * `email_ad_bookings`, `email_ad_sends` and `email_ad_slot_daily`.
 * Parameterized SQL over a `DataSource`; nothing outside `modules/ads` reads
 * them, and no row names a recipient.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  EmailAdBookingStatus,
  EmailAdPosition,
  EmailAdSlotCounts,
  EmailAdSlotStatus,
  EmailAdTemplate,
  ReferralFeeTerms,
} from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

export interface SlotRow {
  readonly id: string;
  readonly templateKey: EmailAdTemplate;
  readonly position: EmailAdPosition;
  readonly name: string;
  readonly status: EmailAdSlotStatus;
  readonly createdBy: string | null;
  readonly createdAt: Date;
  readonly updatedAt: Date;
}

export interface BookingRow {
  readonly id: string;
  readonly slotId: string;
  readonly campaignId: string;
  readonly businessId: string;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly maxSends: number;
  readonly sends: number;
  readonly clicks: number;
  readonly currency: string;
  readonly feeScheduleId: string;
  readonly feeTerms: ReferralFeeTerms;
  readonly pricePerThousandMinor: number;
  readonly status: EmailAdBookingStatus;
  readonly requestedBy: string | null;
  readonly decidedBy: string | null;
  readonly decidedAt: Date | null;
  readonly decisionNote: string | null;
  readonly cancelledBy: string | null;
  readonly cancelledAt: Date | null;
  readonly createdAt: Date;
}

export interface NewBooking {
  readonly slotId: string;
  readonly campaignId: string;
  readonly businessId: string;
  readonly startsOn: string;
  readonly endsOn: string;
  readonly maxSends: number;
  readonly currency: string;
  readonly feeTerms: ReferralFeeTerms;
  readonly pricePerThousandMinor: number;
  readonly requestedBy: string;
}

export interface SlotDayRow extends EmailAdSlotCounts {
  readonly slotId: string;
  readonly day: string;
  readonly clicks: number;
}

/** The unique index a second slot at one template and position trips over. */
export const SLOT_PLACE_UNIQUE = 'email_ad_slots_place_unique';

const SLOT_COLUMNS = `id, template_key, position, name, status, created_by, created_at, updated_at`;
const BOOKING_COLUMNS = `id, slot_id, campaign_id, business_id,
  to_char(starts_on, 'YYYY-MM-DD') AS starts_on, to_char(ends_on, 'YYYY-MM-DD') AS ends_on,
  max_sends, sends, clicks, currency, fee_schedule_id, fee_terms_json, price_per_thousand_minor,
  status, requested_by, decided_by, decided_at, decision_note, cancelled_by, cancelled_at,
  created_at`;

type Raw = Record<string, unknown>;

@Injectable()
export class EmailAdStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /* ------------------------------------------------------------------ slots */

  async slots(filter: { readonly status?: EmailAdSlotStatus } = {}): Promise<SlotRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${SLOT_COLUMNS} FROM email_ad_slots
       WHERE ($1::text IS NULL OR status = $1)
       ORDER BY template_key, array_position(ARRAY['top', 'bottom'], position), id`,
      [filter.status ?? null],
    );
    return rows.map(toSlot);
  }

  async slot(id: string, manager?: EntityManager): Promise<SlotRow | null> {
    const rows: Raw[] = await (manager ?? this.dataSource.manager).query(
      `SELECT ${SLOT_COLUMNS} FROM email_ad_slots WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toSlot(rows[0]);
  }

  async lockSlot(
    manager: EntityManager,
    id: string,
    mode: 'share' | 'update',
  ): Promise<SlotRow | null> {
    const rows: Raw[] = await manager.query(
      `SELECT ${SLOT_COLUMNS} FROM email_ad_slots WHERE id = $1 FOR ${mode === 'share' ? 'SHARE' : 'UPDATE'}`,
      [id],
    );
    return rows[0] === undefined ? null : toSlot(rows[0]);
  }

  async insertSlot(
    manager: EntityManager,
    slot: {
      readonly templateKey: EmailAdTemplate;
      readonly position: EmailAdPosition;
      readonly name: string;
      readonly createdBy: string;
    },
  ): Promise<SlotRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO email_ad_slots (template_key, position, name, created_by)
       VALUES ($1, $2, $3, $4) RETURNING ${SLOT_COLUMNS}`,
      [slot.templateKey, slot.position, slot.name, slot.createdBy],
    );
    return toSlot(only(rows, 'email_ad_slots insert'));
  }

  async patchSlot(
    manager: EntityManager,
    id: string,
    patch: {
      readonly name?: string | undefined;
      readonly status?: EmailAdSlotStatus | undefined;
      readonly now: Date;
    },
  ): Promise<SlotRow> {
    const rows: Raw[] = await manager.query(
      `WITH u AS (
         UPDATE email_ad_slots SET name = COALESCE($2, name), status = COALESCE($3, status), updated_at = $4
       WHERE id = $1 RETURNING ${SLOT_COLUMNS}
       )
       SELECT * FROM u`,
      [id, patch.name ?? null, patch.status ?? null, patch.now],
    );
    return toSlot(only(rows, 'email_ad_slots update'));
  }

  /** The open slots of a template. */
  async openSlotsOf(templateKey: string): Promise<SlotRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${SLOT_COLUMNS} FROM email_ad_slots WHERE template_key = $1 AND status = 'open'`,
      [templateKey],
    );
    return rows.map(toSlot);
  }

  /* --------------------------------------------------------------- bookings */

  async insertBooking(manager: EntityManager, booking: NewBooking): Promise<BookingRow> {
    const rows: Raw[] = await manager.query(
      `INSERT INTO email_ad_bookings (slot_id, campaign_id, business_id, starts_on, ends_on,
         max_sends, currency, fee_schedule_id, fee_terms_json, price_per_thousand_minor,
         requested_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
       RETURNING ${BOOKING_COLUMNS}`,
      [
        booking.slotId,
        booking.campaignId,
        booking.businessId,
        booking.startsOn,
        booking.endsOn,
        booking.maxSends,
        booking.currency,
        booking.feeTerms.feeScheduleId,
        JSON.stringify(booking.feeTerms),
        booking.pricePerThousandMinor,
        booking.requestedBy,
      ],
    );
    return toBooking(only(rows, 'email_ad_bookings insert'));
  }

  async booking(id: string, manager?: EntityManager): Promise<BookingRow | null> {
    const rows: Raw[] = await (manager ?? this.dataSource.manager).query(
      `SELECT ${BOOKING_COLUMNS} FROM email_ad_bookings WHERE id = $1`,
      [id],
    );
    return rows[0] === undefined ? null : toBooking(rows[0]);
  }

  async bookingsByIds(ids: readonly string[]): Promise<BookingRow[]> {
    if (ids.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${BOOKING_COLUMNS} FROM email_ad_bookings WHERE id = ANY($1::uuid[])`,
      [[...ids]],
    );
    return rows.map(toBooking);
  }

  async lockBooking(manager: EntityManager, id: string): Promise<BookingRow | null> {
    const rows: Raw[] = await manager.query(
      `SELECT ${BOOKING_COLUMNS} FROM email_ad_bookings WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] === undefined ? null : toBooking(rows[0]);
  }

  async bookingsOf(businessId: string, limit: number): Promise<BookingRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${BOOKING_COLUMNS} FROM email_ad_bookings WHERE business_id = $1
       ORDER BY created_at DESC, id LIMIT $2`,
      [businessId, limit],
    );
    return rows.map(toBooking);
  }

  async listBookings(filter: {
    readonly status: EmailAdBookingStatus | null;
    readonly limit: number;
    readonly offset: number;
  }): Promise<{ items: BookingRow[]; total: number }> {
    const [rows, counted] = await Promise.all([
      this.dataSource.query(
        `SELECT ${BOOKING_COLUMNS} FROM email_ad_bookings WHERE ($1::text IS NULL OR status = $1)
         ORDER BY created_at DESC, id LIMIT $2 OFFSET $3`,
        [filter.status, filter.limit, filter.offset],
      ) as Promise<Raw[]>,
      this.dataSource.query(
        `SELECT count(*)::int AS n FROM email_ad_bookings WHERE ($1::text IS NULL OR status = $1)`,
        [filter.status],
      ) as Promise<{ n: number }[]>,
    ]);
    return { items: rows.map(toBooking), total: counted[0]?.n ?? 0 };
  }

  async decide(
    manager: EntityManager,
    id: string,
    decision: {
      readonly status: 'approved' | 'rejected';
      readonly by: string;
      readonly note: string | null;
      readonly now: Date;
    },
  ): Promise<BookingRow> {
    const rows: Raw[] = await manager.query(
      `WITH u AS (
         UPDATE email_ad_bookings SET status = $2, decided_by = $3, decided_at = $5,
         decision_note = $4, updated_at = $5
       WHERE id = $1 RETURNING ${BOOKING_COLUMNS}
       )
       SELECT * FROM u`,
      [id, decision.status, decision.by, decision.note, decision.now],
    );
    return toBooking(only(rows, 'email_ad_bookings decide'));
  }

  async cancel(manager: EntityManager, id: string, by: string, now: Date): Promise<BookingRow> {
    const rows: Raw[] = await manager.query(
      `WITH u AS (
         UPDATE email_ad_bookings SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3,
         updated_at = $3
       WHERE id = $1 RETURNING ${BOOKING_COLUMNS}
       )
       SELECT * FROM u`,
      [id, by, now],
    );
    return toBooking(only(rows, 'email_ad_bookings cancel'));
  }

  /** Approved bookings of these slots running on `day` with sends left. */
  async liveBookings(slotIds: readonly string[], day: string): Promise<BookingRow[]> {
    if (slotIds.length === 0) return [];
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${BOOKING_COLUMNS} FROM email_ad_bookings
       WHERE slot_id = ANY($1::uuid[]) AND status = 'approved'
         AND starts_on <= $2 AND ends_on >= $2 AND sends < max_sends
       ORDER BY id`,
      [[...slotIds], day],
    );
    return rows.map(toBooking);
  }

  /**
   * Take up to `wanted` sends from a booking's allowance, atomically: the
   * answer is what was granted, never more than is left, and zero for a
   * booking that stopped being approved between the read and now.
   */
  async grant(bookingId: string, wanted: number, now: Date): Promise<number> {
    if (wanted <= 0) return 0;
    const rows: { granted: number }[] = await this.dataSource.query(
      `WITH b AS (
         SELECT id, LEAST($2::int, max_sends - sends) AS g FROM email_ad_bookings
         WHERE id = $1 AND status = 'approved' FOR UPDATE
       ), u AS (
         UPDATE email_ad_bookings e SET sends = e.sends + b.g, updated_at = $3
         FROM b WHERE e.id = b.id AND b.g > 0
         RETURNING b.g AS granted
       )
       SELECT granted FROM u`,
      [bookingId, wanted, now],
    );
    return Number(rows[0]?.granted ?? 0);
  }

  /**
   * One booking's units in one send group: created with its recipients, or
   * grown on a partial retry. Answers the row id — the click token.
   */
  async recordSend(
    bookingId: string,
    sendKey: string,
    day: string,
    recipients: number,
  ): Promise<string> {
    const rows: { id: string }[] = await this.dataSource.query(
      `INSERT INTO email_ad_sends (booking_id, send_key, day, recipients)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (send_key, booking_id)
         DO UPDATE SET recipients = email_ad_sends.recipients + EXCLUDED.recipients
       RETURNING id`,
      [bookingId, sendKey, day, recipients],
    );
    return only(rows as unknown as Raw[], 'email_ad_sends upsert')['id'] as string;
  }

  /** The click tokens a send group already has, by booking. */
  async tokensOf(sendKey: string, bookingIds: readonly string[]): Promise<Map<string, string>> {
    if (bookingIds.length === 0) return new Map();
    const rows: { id: string; booking_id: string }[] = await this.dataSource.query(
      `SELECT id, booking_id FROM email_ad_sends WHERE send_key = $1 AND booking_id = ANY($2::uuid[])`,
      [sendKey, [...bookingIds]],
    );
    return new Map(rows.map((row) => [row.booking_id, row.id]));
  }

  /** Add one page's counts to its slot's day. */
  async addSlotDay(slotId: string, day: string, counts: EmailAdSlotCounts): Promise<void> {
    await this.dataSource.query(
      `INSERT INTO email_ad_slot_daily (slot_id, day, considered, filled, suppressed_premium, capped, unfilled)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (slot_id, day) DO UPDATE SET
         considered = email_ad_slot_daily.considered + EXCLUDED.considered,
         filled = email_ad_slot_daily.filled + EXCLUDED.filled,
         suppressed_premium = email_ad_slot_daily.suppressed_premium + EXCLUDED.suppressed_premium,
         capped = email_ad_slot_daily.capped + EXCLUDED.capped,
         unfilled = email_ad_slot_daily.unfilled + EXCLUDED.unfilled`,
      [
        slotId,
        day,
        counts.considered,
        counts.filled,
        counts.suppressedPremium,
        counts.capped,
        counts.unfilled,
      ],
    );
  }

  /** Count one click on a send group and its booking. `false` for an unknown token. */
  async click(token: string): Promise<boolean> {
    const rows: { id: string }[] = await this.dataSource.query(
      `WITH s AS (
         UPDATE email_ad_sends SET clicks = clicks + 1 WHERE id = $1 RETURNING booking_id
       ), bk AS (
         UPDATE email_ad_bookings b SET clicks = b.clicks + 1 FROM s WHERE b.id = s.booking_id
         RETURNING b.id
       )
       SELECT id FROM bk`,
      [token],
    );
    return rows.length > 0;
  }

  /* ---------------------------------------------------------------- reports */

  async bookingDays(bookingId: string): Promise<{ day: string; sends: number; clicks: number }[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT to_char(day, 'YYYY-MM-DD') AS day, sum(recipients)::bigint AS sends,
              sum(clicks)::bigint AS clicks
       FROM email_ad_sends WHERE booking_id = $1 GROUP BY day ORDER BY day DESC`,
      [bookingId],
    );
    return rows.map((row) => ({
      day: String(row['day']),
      sends: Number(row['sends']),
      clicks: Number(row['clicks']),
    }));
  }

  async slotDays(from: string, to: string): Promise<SlotDayRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT d.slot_id, to_char(d.day, 'YYYY-MM-DD') AS day, d.considered, d.filled,
              d.suppressed_premium, d.capped, d.unfilled,
              COALESCE((SELECT sum(s.clicks) FROM email_ad_sends s
                        JOIN email_ad_bookings b ON b.id = s.booking_id
                        WHERE b.slot_id = d.slot_id AND s.day = d.day), 0)::bigint AS clicks
       FROM email_ad_slot_daily d
       WHERE d.day BETWEEN $1 AND $2
       ORDER BY d.day DESC, d.slot_id`,
      [from, to],
    );
    return rows.map((row) => ({
      slotId: String(row['slot_id']),
      day: String(row['day']),
      considered: Number(row['considered']),
      filled: Number(row['filled']),
      suppressedPremium: Number(row['suppressed_premium']),
      capped: Number(row['capped']),
      unfilled: Number(row['unfilled']),
      clicks: Number(row['clicks']),
    }));
  }

  /* ---------------------------------------------------------------- erasure */

  /** `AUTH-6`: bookings and slots keep what happened and forget who did it. */
  async forgetPerson(userId: string): Promise<number> {
    const rows: { n: number }[] = await this.dataSource.query(
      `WITH a AS (
         UPDATE email_ad_slots SET created_by = NULL WHERE created_by = $1 RETURNING 1
       ), bk AS (
         UPDATE email_ad_bookings SET
           requested_by = CASE WHEN requested_by = $1 THEN NULL ELSE requested_by END,
           decided_by = CASE WHEN decided_by = $1 THEN NULL ELSE decided_by END,
           cancelled_by = CASE WHEN cancelled_by = $1 THEN NULL ELSE cancelled_by END
         WHERE requested_by = $1 OR decided_by = $1 OR cancelled_by = $1 RETURNING 1
       )
       SELECT ((SELECT count(*) FROM a) + (SELECT count(*) FROM bk))::int AS n`,
      [userId],
    );
    return rows[0]?.n ?? 0;
  }

  /** `AUTH-8`: the bookings this account requested. */
  async requestedBy(userId: string): Promise<BookingRow[]> {
    const rows: Raw[] = await this.dataSource.query(
      `SELECT ${BOOKING_COLUMNS} FROM email_ad_bookings WHERE requested_by = $1
       ORDER BY created_at DESC LIMIT 500`,
      [userId],
    );
    return rows.map(toBooking);
  }
}

function only(rows: readonly Raw[], what: string): Raw {
  const row = rows[0];
  if (row === undefined) throw new Error(`${what} returned no row`);
  return row;
}

function dateOrNull(value: unknown): Date | null {
  return value === null || value === undefined ? null : new Date(value as string | Date);
}

function toSlot(row: Raw): SlotRow {
  return {
    id: String(row['id']),
    templateKey: row['template_key'] as EmailAdTemplate,
    position: row['position'] as EmailAdPosition,
    name: String(row['name']),
    status: row['status'] as EmailAdSlotStatus,
    createdBy: (row['created_by'] as string | null) ?? null,
    createdAt: new Date(row['created_at'] as string | Date),
    updatedAt: new Date(row['updated_at'] as string | Date),
  };
}

function toBooking(row: Raw): BookingRow {
  return {
    id: String(row['id']),
    slotId: String(row['slot_id']),
    campaignId: String(row['campaign_id']),
    businessId: String(row['business_id']),
    startsOn: String(row['starts_on']),
    endsOn: String(row['ends_on']),
    maxSends: Number(row['max_sends']),
    sends: Number(row['sends']),
    clicks: Number(row['clicks']),
    currency: String(row['currency']).trim(),
    feeScheduleId: String(row['fee_schedule_id']),
    feeTerms: row['fee_terms_json'] as ReferralFeeTerms,
    pricePerThousandMinor: Number(row['price_per_thousand_minor']),
    status: row['status'] as EmailAdBookingStatus,
    requestedBy: (row['requested_by'] as string | null) ?? null,
    decidedBy: (row['decided_by'] as string | null) ?? null,
    decidedAt: dateOrNull(row['decided_at']),
    decisionNote: (row['decision_note'] as string | null) ?? null,
    cancelledBy: (row['cancelled_by'] as string | null) ?? null,
    cancelledAt: dateOrNull(row['cancelled_at']),
    createdAt: new Date(row['created_at'] as string | Date),
  };
}
