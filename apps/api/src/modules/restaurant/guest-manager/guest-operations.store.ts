/**
 * Everything around the Guest Manager's floor — the only code that reads or
 * writes `restaurant_guests`, `guest_texts`, `to_go_orders` and
 * `guest_manager_settings` (P97b · `RST-2`; ADR-131; migration
 * `1789009000000-GuestManagerOperations`), and the read-only projections the
 * guestbook, the calendar, the daily report and the auto-remove sweep take of
 * P81's and P97a's rows.
 *
 * Parameterised SQL mapped by hand, as `guest-manager.store.ts` is (ADR-130
 * §7). Every read of another table here is a projection inside this module;
 * nothing crosses the module boundary.
 *
 * ## A guest's key never leaves this file's callers
 *
 * P81 knows a guest by their account, else by the blind index of their
 * number ({@link guestKeyOf}). The wire carries {@link guestIdOf} instead — the
 * first 32 hex characters of `sha256(business || ':' || key)` — and
 * {@link GUEST_ID_SQL} is the same digest in PostgreSQL, so a guest the book
 * knows and nobody has written about can still be found by the id the list
 * gave out. The integration test holds the two to each other.
 */

import { createHash } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type {
  GuestTextDirection,
  GuestTextSubject,
  GuestVisitKind,
  ReservationStatus,
  SeatingPartyKind,
  ToGoStatus,
  WaitlistStatus,
} from '@jeiger/contracts';
import type { DataSource, EntityManager } from 'typeorm';

import { guestKeyOf, type GuestKey } from '../restaurant.store.js';

/** The business-scoped id the wire carries for a guest (see the header). */
export function guestIdOf(businessId: string, guestKey: string): string {
  return createHash('sha256')
    .update(`${businessId}:${guestKey}`, 'utf8')
    .digest('hex')
    .slice(0, 32);
}

/** {@link guestIdOf} in SQL, over a `guest_key` column and the business as `$1`. */
const GUEST_ID_SQL = `left(encode(sha256(convert_to($1::text || ':' || guest_key, 'UTF8')), 'hex'), 32)`;

/**
 * Every guest the book has seen at `$1`: a reservation that was more than a
 * hold, or a party in the line — keyed exactly as P81's record keys them.
 */
const SEEN_SQL = `
  WITH seen AS (
    SELECT CASE WHEN user_id IS NOT NULL THEN 'user:' || user_id
                ELSE 'phone:' || guest_phone_index END AS guest_key,
           user_id, CASE WHEN user_id IS NULL THEN guest_phone_index END AS phone_index,
           guest_name AS name, starts_at AS at
      FROM reservations
     WHERE business_id = $1
       AND status NOT IN ('held', 'expired')
       AND (user_id IS NOT NULL OR guest_phone_index IS NOT NULL)
    UNION ALL
    SELECT CASE WHEN user_id IS NOT NULL THEN 'user:' || user_id
                ELSE 'phone:' || guest_phone_index END,
           user_id, CASE WHEN user_id IS NULL THEN guest_phone_index END,
           guest_name, joined_at
      FROM waitlist_parties
     WHERE business_id = $1
       AND (user_id IS NOT NULL OR guest_phone_index IS NOT NULL)
  ), guests AS (
    SELECT guest_key,
           (array_agg(user_id) FILTER (WHERE user_id IS NOT NULL))[1] AS user_id,
           (array_agg(phone_index) FILTER (WHERE phone_index IS NOT NULL))[1] AS phone_index,
           (array_agg(name ORDER BY at DESC) FILTER (WHERE name IS NOT NULL))[1] AS name,
           max(at) AS last_seen_at
      FROM seen
     GROUP BY guest_key
  )`;

/** A guest the book knows, resolved server-side. */
export interface KnownGuest extends GuestKey {
  readonly guestKey: string;
  readonly guestId: string;
  readonly name: string | null;
  readonly lastSeenAt: Date;
}

export interface GuestProfileRow {
  readonly guestId: string;
  readonly tags: readonly string[];
  readonly note: string | null;
  readonly emailEncrypted: Buffer | null;
  readonly emailConsentAt: Date | null;
}

export interface GuestbookRow extends KnownGuest {
  readonly profile: GuestProfileRow | null;
}

export interface GuestVisitRow {
  readonly kind: GuestVisitKind;
  readonly id: string;
  readonly at: Date;
  readonly partySize: number;
  readonly status: string;
  readonly visitNote: string | null;
}

export interface GuestTextRow {
  readonly id: string;
  readonly businessId: string;
  readonly subjectType: GuestTextSubject;
  readonly subjectId: string;
  readonly direction: GuestTextDirection;
  readonly body: string;
  readonly sentBy: string | null;
  readonly createdAt: Date;
}

export interface ToGoOrderRow {
  readonly id: string;
  readonly businessId: string;
  readonly guestName: string | null;
  readonly guestPhoneEncrypted: Buffer | null;
  readonly guestPhoneIndex: string | null;
  readonly items: string | null;
  readonly pickupAt: Date;
  readonly status: ToGoStatus;
  readonly readyAt: Date | null;
  readonly closedAt: Date | null;
  readonly createdAt: Date;
}

export interface GuestManagerSettingsRow {
  readonly autoNoShowMinutes: number | null;
  readonly posProvider: string;
}

/** The rows one local day's report is computed from. */
export interface DailyReportRows {
  readonly reservations: { status: ReservationStatus; partySize: number }[];
  readonly waitlist: {
    status: WaitlistStatus;
    quotedWaitMinutes: number | null;
    joinedAt: Date;
    seatedAt: Date | null;
  }[];
  readonly seatings: {
    partyKind: SeatingPartyKind;
    partySize: number;
    seatedAt: Date;
    clearedAt: Date | null;
    sectionIds: (string | null)[];
  }[];
  readonly sections: Map<string, string>;
  readonly toGo: { status: ToGoStatus }[];
  readonly texts: { direction: GuestTextDirection }[];
}

interface GuestRecord {
  guest_key: string;
  guest_id: string;
  user_id: string | null;
  phone_index: string | null;
  name: string | null;
  last_seen_at: Date | string;
}

interface ProfileRecord {
  guest_id: string;
  tags: string[] | null;
  note: string | null;
  email_encrypted: Buffer | null;
  email_consent_at: Date | string | null;
}

interface TextRecord {
  id: string;
  business_id: string;
  subject_type: GuestTextSubject;
  subject_id: string;
  direction: GuestTextDirection;
  body: string;
  sent_by: string | null;
  created_at: Date | string;
}

interface ToGoRecord {
  id: string;
  business_id: string;
  guest_name: string | null;
  guest_phone_encrypted: Buffer | null;
  guest_phone_index: string | null;
  items: string | null;
  pickup_at: Date | string;
  status: ToGoStatus;
  ready_at: Date | string | null;
  closed_at: Date | string | null;
  created_at: Date | string;
}

const date = (value: Date | string): Date => new Date(value);
const dateOrNull = (value: Date | string | null): Date | null =>
  value === null ? null : new Date(value);

function guestOf(row: GuestRecord): KnownGuest {
  return {
    guestKey: row.guest_key,
    guestId: row.guest_id,
    userId: row.user_id,
    phoneIndex: row.phone_index,
    name: row.name,
    lastSeenAt: date(row.last_seen_at),
  };
}

function profileOf(row: ProfileRecord): GuestProfileRow {
  return {
    guestId: row.guest_id,
    tags: [...(row.tags ?? [])],
    note: row.note,
    emailEncrypted: row.email_encrypted,
    emailConsentAt: dateOrNull(row.email_consent_at),
  };
}

function textOf(row: TextRecord): GuestTextRow {
  return {
    id: row.id,
    businessId: row.business_id,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    direction: row.direction,
    body: row.body,
    sentBy: row.sent_by,
    createdAt: date(row.created_at),
  };
}

function toGoOf(row: ToGoRecord): ToGoOrderRow {
  return {
    id: row.id,
    businessId: row.business_id,
    guestName: row.guest_name,
    guestPhoneEncrypted: row.guest_phone_encrypted,
    guestPhoneIndex: row.guest_phone_index,
    items: row.items,
    pickupAt: date(row.pickup_at),
    status: row.status,
    readyAt: dateOrNull(row.ready_at),
    closedAt: dateOrNull(row.closed_at),
    createdAt: date(row.created_at),
  };
}

const TEXT_COLUMNS =
  'id, business_id, subject_type, subject_id, direction, body, sent_by, created_at';
const TO_GO_COLUMNS = `id, business_id, guest_name, guest_phone_encrypted, guest_phone_index,
  items, pickup_at, status, ready_at, closed_at, created_at`;

@Injectable()
export class GuestOperationsStore {
  constructor(@InjectDataSource() private readonly dataSource: DataSource) {}

  private manager(manager?: EntityManager): EntityManager {
    return manager ?? this.dataSource.manager;
  }

  async transaction<T>(work: (manager: EntityManager) => Promise<T>): Promise<T> {
    return this.dataSource.transaction(work);
  }

  /*
   * --------------------------------------------------------------- guestbook
   */

  /** A page of the guestbook, most recently seen first; `search` matches the name given. */
  async guestbook(
    businessId: string,
    search: string | null,
    page: { limit: number; offset: number },
  ): Promise<{ items: GuestbookRow[]; total: number }> {
    const rows = await this.manager().query<
      (GuestRecord & Partial<ProfileRecord> & { has_profile: boolean; total: string })[]
    >(
      `${SEEN_SQL}
       SELECT g.guest_key, ${GUEST_ID_SQL} AS guest_id, g.user_id, g.phone_index, g.name,
              g.last_seen_at, p.tags, p.note, p.email_encrypted, p.email_consent_at,
              p.id IS NOT NULL AS has_profile, count(*) OVER () AS total
         FROM guests g
         LEFT JOIN restaurant_guests p
           ON p.business_id = $1 AND p.guest_id = ${GUEST_ID_SQL.replace('guest_key', 'g.guest_key')}
        WHERE $2::text IS NULL OR position(lower($2::text) IN lower(coalesce(g.name, ''))) > 0
        ORDER BY g.last_seen_at DESC, guest_id
        LIMIT $3 OFFSET $4`,
      [businessId, search, page.limit, page.offset],
    );
    return {
      items: rows.map((row) => ({
        ...guestOf(row),
        profile: row.has_profile
          ? profileOf({
              guest_id: row.guest_id,
              tags: row.tags ?? [],
              note: row.note ?? null,
              email_encrypted: row.email_encrypted ?? null,
              email_consent_at: row.email_consent_at ?? null,
            })
          : null,
      })),
      total: rows[0] === undefined ? 0 : Number(rows[0].total),
    };
  }

  /** The guest this id names at this business, if the book has seen them. */
  async knownGuest(
    businessId: string,
    guestId: string,
    manager?: EntityManager,
  ): Promise<KnownGuest | null> {
    const rows = await this.manager(manager).query<GuestRecord[]>(
      `${SEEN_SQL}
       SELECT guest_key, ${GUEST_ID_SQL} AS guest_id, user_id, phone_index, name, last_seen_at
         FROM guests
        WHERE ${GUEST_ID_SQL} = $2`,
      [businessId, guestId],
    );
    return rows[0] === undefined ? null : guestOf(rows[0]);
  }

  /** The guest a phone-keyed party or booking is, whether or not the book has closed it yet. */
  knownGuestOfKey(businessId: string, key: GuestKey): { guestKey: string; guestId: string } | null {
    const guestKey = guestKeyOf(key);
    return guestKey === null ? null : { guestKey, guestId: guestIdOf(businessId, guestKey) };
  }

  async profile(
    businessId: string,
    guestId: string,
    manager?: EntityManager,
  ): Promise<GuestProfileRow | null> {
    const rows = await this.manager(manager).query<ProfileRecord[]>(
      `SELECT guest_id, tags, note, email_encrypted, email_consent_at
         FROM restaurant_guests WHERE business_id = $1 AND guest_id = $2`,
      [businessId, guestId],
    );
    return rows[0] === undefined ? null : profileOf(rows[0]);
  }

  /** Write what the host keeps about a guest; the row is created on first write. */
  async saveProfile(
    businessId: string,
    guest: { guestId: string } & GuestKey,
    profile: { tags: readonly string[]; note: string | null },
    actorId: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `INSERT INTO restaurant_guests (business_id, guest_id, user_id, phone_index, tags, note, updated_by)
       VALUES ($1, $2, $3, $4, $5::text[], $6, $7)
       ON CONFLICT (business_id, guest_id)
       DO UPDATE SET tags = EXCLUDED.tags, note = EXCLUDED.note,
                     updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [
        businessId,
        guest.guestId,
        guest.userId,
        guest.userId === null ? guest.phoneIndex : null,
        [...profile.tags],
        profile.note,
        actorId,
      ],
    );
  }

  /** Email capture: the address and the moment consent was given, or both cleared. */
  async saveEmail(
    businessId: string,
    guest: { guestId: string } & GuestKey,
    email: { envelope: Buffer; consentAt: Date } | null,
    actorId: string | null,
    manager?: EntityManager,
  ): Promise<void> {
    await this.manager(manager).query(
      `INSERT INTO restaurant_guests
         (business_id, guest_id, user_id, phone_index, email_encrypted, email_consent_at, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (business_id, guest_id)
       DO UPDATE SET email_encrypted = EXCLUDED.email_encrypted,
                     email_consent_at = EXCLUDED.email_consent_at,
                     updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [
        businessId,
        guest.guestId,
        guest.userId,
        guest.userId === null ? guest.phoneIndex : null,
        email?.envelope ?? null,
        email?.consentAt ?? null,
        actorId,
      ],
    );
  }

  /**
   * The guest's visits, most recent first, each with the host's note on it —
   * the seating's, else the booking's. Keyed as P81's record keys: an account
   * matches its own rows; a number matches rows with no account.
   */
  async visitsOf(businessId: string, key: GuestKey, limit: number): Promise<GuestVisitRow[]> {
    const rows = await this.manager().query<
      {
        kind: GuestVisitKind;
        id: string;
        at: Date | string;
        party_size: number;
        status: string;
        visit_note: string | null;
      }[]
    >(
      `SELECT 'reservation' AS kind, r.id, r.starts_at AS at, r.party_size, r.status,
              coalesce(s.visit_note, r.host_note) AS visit_note
         FROM reservations r
         LEFT JOIN LATERAL (
           SELECT visit_note FROM table_seatings
            WHERE reservation_id = r.id ORDER BY seated_at DESC LIMIT 1
         ) s ON true
        WHERE r.business_id = $1 AND r.status NOT IN ('held', 'expired')
          AND (r.user_id = $2::uuid
               OR ($2::uuid IS NULL AND r.user_id IS NULL AND r.guest_phone_index = $3))
       UNION ALL
       SELECT 'waitlist', w.id, w.joined_at, w.party_size, w.status, s.visit_note
         FROM waitlist_parties w
         LEFT JOIN table_seatings s ON s.waitlist_party_id = w.id
        WHERE w.business_id = $1
          AND (w.user_id = $2::uuid
               OR ($2::uuid IS NULL AND w.user_id IS NULL AND w.guest_phone_index = $3))
        ORDER BY at DESC, id
        LIMIT $4`,
      [businessId, key.userId, key.phoneIndex, limit],
    );
    return rows.map((row) => ({
      kind: row.kind,
      id: row.id,
      at: date(row.at),
      partySize: Number(row.party_size),
      status: row.status,
      visitNote: row.visit_note,
    }));
  }

  /*
   * -------------------------------------------------------------------- texts
   */

  async insertOutbound(
    text: {
      businessId: string;
      subjectType: GuestTextSubject;
      subjectId: string;
      phoneIndex: string;
      body: string;
      sentBy: string;
      createdAt: Date;
    },
    manager?: EntityManager,
  ): Promise<GuestTextRow> {
    const rows = await this.manager(manager).query<TextRecord[]>(
      `INSERT INTO guest_texts
         (business_id, subject_type, subject_id, direction, phone_index, body, sent_by, created_at)
       VALUES ($1, $2, $3, 'out', $4, $5, $6, $7)
       RETURNING ${TEXT_COLUMNS}`,
      [
        text.businessId,
        text.subjectType,
        text.subjectId,
        text.phoneIndex,
        text.body,
        text.sentBy,
        text.createdAt,
      ],
    );
    return textOf(rows[0] as TextRecord);
  }

  /**
   * A reply, threaded onto the latest text sent to its number since `since`.
   * `null` when nothing was sent to that number (the reply is nobody's), or
   * when this provider message already landed (a redelivered webhook).
   */
  async insertReply(
    reply: { phoneIndex: string; body: string; providerMessageId: string; receivedAt: Date },
    since: Date,
  ): Promise<GuestTextRow | null> {
    const rows = await this.manager().query<TextRecord[]>(
      `WITH latest AS (
         SELECT business_id, subject_type, subject_id
           FROM guest_texts
          WHERE direction = 'out' AND phone_index = $1 AND created_at >= $5
          ORDER BY created_at DESC
          LIMIT 1
       )
       INSERT INTO guest_texts
         (business_id, subject_type, subject_id, direction, phone_index, body,
          provider_message_id, created_at)
       SELECT business_id, subject_type, subject_id, 'in', $1, $2, $3, $4 FROM latest
       ON CONFLICT (provider_message_id) WHERE provider_message_id IS NOT NULL DO NOTHING
       RETURNING ${TEXT_COLUMNS}`,
      [reply.phoneIndex, reply.body, reply.providerMessageId, reply.receivedAt, since],
    );
    return rows[0] === undefined ? null : textOf(rows[0]);
  }

  async thread(
    businessId: string,
    subjectType: GuestTextSubject,
    subjectId: string,
  ): Promise<GuestTextRow[]> {
    const rows = await this.manager().query<TextRecord[]>(
      `SELECT ${TEXT_COLUMNS} FROM guest_texts
        WHERE business_id = $1 AND subject_type = $2 AND subject_id = $3
        ORDER BY created_at, id`,
      [businessId, subjectType, subjectId],
    );
    return rows.map(textOf);
  }

  /** A text the engine would not take: it never went, so the thread must not show it. */
  async deleteText(textId: string): Promise<void> {
    await this.manager().query(`DELETE FROM guest_texts WHERE id = $1`, [textId]);
  }

  /** Has this provider message already landed? (A redelivered webhook.) */
  async hasProviderMessage(providerMessageId: string): Promise<boolean> {
    const rows = await this.manager().query<{ id: string }[]>(
      `SELECT id FROM guest_texts WHERE provider_message_id = $1`,
      [providerMessageId],
    );
    return rows.length > 0;
  }

  /** Texts this business sent since `since` — the daily cap's count. */
  async sentSince(businessId: string, since: Date, manager?: EntityManager): Promise<number> {
    const rows = await this.manager(manager).query<{ sent: number }[]>(
      `SELECT count(*)::int AS sent FROM guest_texts
        WHERE business_id = $1 AND direction = 'out' AND created_at >= $2`,
      [businessId, since],
    );
    return Number(rows[0]?.sent ?? 0);
  }

  /** Serialises the daily cap's count-then-insert for one business. */
  async lockTexting(businessId: string, manager: EntityManager): Promise<void> {
    await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended('guest_texts:' || $1, 0))`, [
      businessId,
    ]);
  }

  /*
   * -------------------------------------------------------------------- to-go
   */

  async insertToGo(order: {
    businessId: string;
    guestName: string;
    guestPhoneEncrypted: Buffer | null;
    guestPhoneIndex: string | null;
    items: string;
    pickupAt: Date;
    createdBy: string;
  }): Promise<ToGoOrderRow> {
    const rows = await this.manager().query<ToGoRecord[]>(
      `INSERT INTO to_go_orders
         (business_id, guest_name, guest_phone_encrypted, guest_phone_index, items, pickup_at,
          created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       RETURNING ${TO_GO_COLUMNS}`,
      [
        order.businessId,
        order.guestName,
        order.guestPhoneEncrypted,
        order.guestPhoneIndex,
        order.items,
        order.pickupAt,
        order.createdBy,
      ],
    );
    return toGoOf(rows[0] as ToGoRecord);
  }

  async toGoOrders(
    businessId: string,
    window: { from: Date; to: Date },
    status: ToGoStatus | undefined,
  ): Promise<ToGoOrderRow[]> {
    const rows = await this.manager().query<ToGoRecord[]>(
      `SELECT ${TO_GO_COLUMNS} FROM to_go_orders
        WHERE business_id = $1 AND pickup_at >= $2 AND pickup_at < $3
          AND ($4::text IS NULL OR status = $4)
        ORDER BY pickup_at, id`,
      [businessId, window.from, window.to, status ?? null],
    );
    return rows.map(toGoOf);
  }

  async findToGo(
    businessId: string,
    orderId: string,
    manager?: EntityManager,
  ): Promise<ToGoOrderRow | null> {
    const rows = await this.manager(manager).query<ToGoRecord[]>(
      `SELECT ${TO_GO_COLUMNS} FROM to_go_orders WHERE business_id = $1 AND id = $2`,
      [businessId, orderId],
    );
    return rows[0] === undefined ? null : toGoOf(rows[0]);
  }

  async lockToGo(
    businessId: string,
    orderId: string,
    manager: EntityManager,
  ): Promise<ToGoOrderRow | null> {
    const rows = await manager.query<ToGoRecord[]>(
      `SELECT ${TO_GO_COLUMNS} FROM to_go_orders WHERE business_id = $1 AND id = $2 FOR UPDATE`,
      [businessId, orderId],
    );
    return rows[0] === undefined ? null : toGoOf(rows[0]);
  }

  async setToGoStatus(
    orderId: string,
    status: ToGoStatus,
    now: Date,
    manager: EntityManager,
  ): Promise<void> {
    await manager.query(
      `UPDATE to_go_orders
          SET status = $2,
              ready_at = CASE WHEN $2 = 'ready' THEN $3 ELSE ready_at END,
              closed_at = CASE WHEN $2 IN ('picked_up', 'cancelled') THEN $3 ELSE closed_at END,
              updated_at = now()
        WHERE id = $1`,
      [orderId, status, now],
    );
  }

  /*
   * ----------------------------------------------------------------- settings
   */

  async settings(businessId: string): Promise<GuestManagerSettingsRow | null> {
    const rows = await this.manager().query<
      { auto_no_show_minutes: number | null; pos_provider: string }[]
    >(
      `SELECT auto_no_show_minutes, pos_provider FROM guest_manager_settings WHERE business_id = $1`,
      [businessId],
    );
    const row = rows[0];
    return row === undefined
      ? null
      : {
          autoNoShowMinutes:
            row.auto_no_show_minutes === null ? null : Number(row.auto_no_show_minutes),
          posProvider: row.pos_provider,
        };
  }

  async saveSettings(
    businessId: string,
    settings: GuestManagerSettingsRow,
    actorId: string,
  ): Promise<void> {
    await this.manager().query(
      `INSERT INTO guest_manager_settings (business_id, auto_no_show_minutes, pos_provider, updated_by)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (business_id)
       DO UPDATE SET auto_no_show_minutes = EXCLUDED.auto_no_show_minutes,
                     pos_provider = EXCLUDED.pos_provider,
                     updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [businessId, settings.autoNoShowMinutes, settings.posProvider, actorId],
    );
  }

  /**
   * Confirmed bookings past their business's auto-remove point, soonest first
   * — the sweep's page. Nobody arrived: an `arrived` party is in the building.
   */
  async autoNoShowDue(now: Date, limit: number): Promise<{ id: string; businessId: string }[]> {
    const rows = await this.manager().query<{ id: string; business_id: string }[]>(
      `SELECT r.id, r.business_id
         FROM reservations r
         JOIN guest_manager_settings g ON g.business_id = r.business_id
        WHERE r.status = 'confirmed'
          AND g.auto_no_show_minutes IS NOT NULL
          AND r.starts_at + make_interval(mins => g.auto_no_show_minutes) <= $1
        ORDER BY r.starts_at, r.id
        LIMIT $2`,
      [now, limit],
    );
    return rows.map((row) => ({ id: row.id, businessId: row.business_id }));
  }

  /*
   * ------------------------------------------------------------------ reports
   */

  /** Every row one local day's report is computed from: `[from, to)` is that day. */
  async dailyReportRows(businessId: string, from: Date, to: Date): Promise<DailyReportRows> {
    const window = [businessId, from, to];
    const [reservations, waitlist, seatings, sections, toGo, texts] = await Promise.all([
      this.manager().query<{ status: ReservationStatus; party_size: number }[]>(
        `SELECT status, party_size FROM reservations
          WHERE business_id = $1 AND starts_at >= $2 AND starts_at < $3`,
        window,
      ),
      this.manager().query<
        {
          status: WaitlistStatus;
          quoted_wait_minutes: number | null;
          joined_at: Date | string;
          seated_at: Date | string | null;
        }[]
      >(
        `SELECT status, quoted_wait_minutes, joined_at, seated_at FROM waitlist_parties
          WHERE business_id = $1 AND joined_at >= $2 AND joined_at < $3`,
        window,
      ),
      this.manager().query<
        {
          party_kind: SeatingPartyKind;
          party_size: number;
          seated_at: Date | string;
          cleared_at: Date | string | null;
          section_ids: (string | null)[] | null;
        }[]
      >(
        `SELECT s.party_kind, s.party_size, s.seated_at, s.cleared_at,
                (SELECT array_agg(t.section_id) FROM table_seating_tables st
                   JOIN restaurant_tables t ON t.id = st.table_id
                  WHERE st.seating_id = s.id) AS section_ids
           FROM table_seatings s
          WHERE s.business_id = $1 AND s.seated_at >= $2 AND s.seated_at < $3`,
        window,
      ),
      this.manager().query<{ id: string; name: string }[]>(
        `SELECT id, name FROM table_sections WHERE business_id = $1`,
        [businessId],
      ),
      this.manager().query<{ status: ToGoStatus }[]>(
        `SELECT status FROM to_go_orders
          WHERE business_id = $1 AND pickup_at >= $2 AND pickup_at < $3`,
        window,
      ),
      this.manager().query<{ direction: GuestTextDirection }[]>(
        `SELECT direction FROM guest_texts
          WHERE business_id = $1 AND created_at >= $2 AND created_at < $3`,
        window,
      ),
    ]);
    return {
      reservations: reservations.map((row) => ({
        status: row.status,
        partySize: Number(row.party_size),
      })),
      waitlist: waitlist.map((row) => ({
        status: row.status,
        quotedWaitMinutes:
          row.quoted_wait_minutes === null ? null : Number(row.quoted_wait_minutes),
        joinedAt: date(row.joined_at),
        seatedAt: dateOrNull(row.seated_at),
      })),
      seatings: seatings.map((row) => ({
        partyKind: row.party_kind,
        partySize: Number(row.party_size),
        seatedAt: date(row.seated_at),
        clearedAt: dateOrNull(row.cleared_at),
        sectionIds: row.section_ids ?? [],
      })),
      sections: new Map(sections.map((row) => [row.id, row.name])),
      toGo,
      texts,
    };
  }

  /** Bookings starting in `[from, to)`, counted by the local date in `timezone` and status. */
  async calendarCounts(
    businessId: string,
    timezone: string,
    from: Date,
    to: Date,
  ): Promise<{
    reservations: { date: string; status: ReservationStatus; count: number; covers: number }[];
    venueBookings: { date: string; count: number }[];
  }> {
    const [reservations, venueBookings] = await Promise.all([
      this.manager().query<
        { date: string; status: ReservationStatus; count: number; covers: number }[]
      >(
        `SELECT to_char(starts_at AT TIME ZONE $2, 'YYYY-MM-DD') AS date, status,
                count(*)::int AS count, sum(party_size)::int AS covers
           FROM reservations
          WHERE business_id = $1 AND starts_at >= $3 AND starts_at < $4
          GROUP BY 1, 2`,
        [businessId, timezone, from, to],
      ),
      this.manager().query<{ date: string; count: number }[]>(
        `SELECT to_char(slot_start AT TIME ZONE $2, 'YYYY-MM-DD') AS date, count(*)::int AS count
           FROM venue_bookings
          WHERE business_id = $1 AND status = 'accepted' AND slot_start >= $3 AND slot_start < $4
          GROUP BY 1`,
        [businessId, timezone, from, to],
      ),
    ]);
    return {
      reservations: reservations.map((row) => ({
        date: row.date,
        status: row.status,
        count: Number(row.count),
        covers: Number(row.covers),
      })),
      venueBookings: venueBookings.map((row) => ({ date: row.date, count: Number(row.count) })),
    };
  }

  /*
   * ------------------------------------------------------------- data rights
   */

  /** `AUTH-6`: what the restaurant kept about an account, and the texts on its bookings. */
  async ofUser(userId: string): Promise<{
    profiles: (GuestProfileRow & { businessId: string })[];
    texts: GuestTextRow[];
  }> {
    const [profiles, texts] = await Promise.all([
      this.manager().query<(ProfileRecord & { business_id: string })[]>(
        `SELECT business_id, guest_id, tags, note, email_encrypted, email_consent_at
           FROM restaurant_guests WHERE user_id = $1 ORDER BY created_at, id`,
        [userId],
      ),
      this.manager().query<TextRecord[]>(
        `SELECT ${TEXT_COLUMNS} FROM guest_texts t
          WHERE (t.subject_type = 'reservation'
                 AND t.subject_id IN (SELECT id FROM reservations WHERE user_id = $1))
             OR (t.subject_type = 'waitlist'
                 AND t.subject_id IN (SELECT id FROM waitlist_parties WHERE user_id = $1))
          ORDER BY t.created_at, t.id`,
        [userId],
      ),
    ]);
    return {
      profiles: profiles.map((row) =>
        Object.assign(profileOf(row), { businessId: row.business_id }),
      ),
      texts: texts.map(textOf),
    };
  }

  /**
   * `AUTH-6` erasure, run **before** the booking rows are detached (they are
   * how the texts are found): the profile goes, the texts on the account's
   * bookings and parties go, the host's notes on their seatings go, and
   * whoever on a team sent a text or wrote a profile is forgotten.
   */
  async eraseUser(
    userId: string,
    manager: EntityManager,
  ): Promise<{ removed: number; retained: number }> {
    // Each statement counts through a CTE: `manager.query` hands an
    // `UPDATE … RETURNING` back as `[rows, affected]` (the P50 rule).
    const count = async (sql: string): Promise<number> => {
      const rows = await manager.query<{ n: number }[]>(
        `WITH changed AS (${sql}) SELECT count(*)::int AS n FROM changed`,
        [userId],
      );
      return Number(rows[0]?.n ?? 0);
    };
    const texts = await count(
      `DELETE FROM guest_texts t
        WHERE (t.subject_type = 'reservation'
               AND t.subject_id IN (SELECT id FROM reservations WHERE user_id = $1))
           OR (t.subject_type = 'waitlist'
               AND t.subject_id IN (SELECT id FROM waitlist_parties WHERE user_id = $1))
       RETURNING t.id`,
    );
    const profiles = await count(`DELETE FROM restaurant_guests WHERE user_id = $1 RETURNING id`);
    const notes = await count(
      `UPDATE table_seatings SET visit_note = NULL
        WHERE visit_note IS NOT NULL
          AND (reservation_id IN (SELECT id FROM reservations WHERE user_id = $1)
               OR waitlist_party_id IN (SELECT id FROM waitlist_parties WHERE user_id = $1))
       RETURNING id`,
    );
    const staff =
      (await count(`UPDATE guest_texts SET sent_by = NULL WHERE sent_by = $1 RETURNING id`)) +
      (await count(
        `UPDATE restaurant_guests SET updated_by = NULL WHERE updated_by = $1 RETURNING id`,
      )) +
      (await count(
        `UPDATE to_go_orders SET created_by = NULL WHERE created_by = $1 RETURNING id`,
      )) +
      (await count(
        `UPDATE guest_manager_settings SET updated_by = NULL WHERE updated_by = $1
         RETURNING business_id`,
      ));
    return { removed: profiles + texts, retained: notes + staff };
  }
}
