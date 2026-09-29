/**
 * Guest Manager — everything around the floor (`RST-2`; feature map §22 rows 3
 * and 4; P97b, ADR-131).
 *
 * P97a drew the floor (`guest-manager.ts`). This file holds the rest of the
 * row's vocabulary: the guestbook and a guest's profile, visit notes, email
 * capture, two-way texting on a party's number, to-go orders, the book's
 * calendar, the daily report, the Guest Manager's own settings (auto-remove of
 * a no-show, which POS it talks to), and the full kiosk's host sync.
 *
 * ## A guest is who the book already knows, never a new identity
 *
 * P81's record ("visits, no-shows, late cancels") keys a guest by their
 * account, else by the blind index of the number they gave. The guestbook is
 * the same key. It never leaves the server: the index is an account lookup key
 * (ADR-089 §6), so the wire carries {@link GuestIdSchema} — a digest of the
 * business and the key, stable per business and meaningless anywhere else.
 *
 * ## What is deliberately not decided here
 *
 * - **Prices.** A to-go order is a ticket on the host stand — who, what, when —
 *   with no money on it: menus, prices and online ordering are `RST-3`'s
 *   (P98), and "no float money / every movement is a transaction" is a rule a
 *   free-text order cannot keep (PRD §12 q872).
 * - **Which requests a kiosk offers, how long a text thread stays open, which
 *   POS adapters exist.** Config rows (PRD §12 q870, q871, q874).
 */

import { z } from 'zod';

import { CalendarDateSchema, type CalendarDate } from './business-hours.js';
import { SeatingPartyKindSchema, type SeatingPartyKind } from './guest-manager.js';
import { PhoneNumberSchema } from './identity.js';
import { IdSchema, IsoDateTimeSchema } from './primitives.js';
import {
  GuestHistorySchema,
  RESERVATION_STATUSES,
  ReservationStatusSchema,
  type ReservationStatus,
} from './reservations.js';
import { WAITLIST_STATUSES, type WaitlistStatus } from './waitlist.js';

const MS_PER_MINUTE = 60_000;

/*
 * ---------------------------------------------------------------------------
 * Ceilings — wire bounds, not product rules
 * ---------------------------------------------------------------------------
 */

/** Tags a host may put on one guest. */
export const GUEST_TAGS_MAX = 10;
/** The longest standing note on a guest, and on one visit. */
export const GUEST_NOTE_MAX = 1000;
/** One SMS body a host types. Two segments; the template adds the venue's name. */
export const GUEST_TEXT_MAX = 320;
/** How many days one calendar read may span. */
export const BOOK_CALENDAR_MAX_DAYS = 62;

/*
 * ---------------------------------------------------------------------------
 * The guestbook
 * ---------------------------------------------------------------------------
 */

/** 32 lowercase hex characters: the business-scoped digest of a guest's key. */
export const GuestIdSchema = z.string().regex(/^[0-9a-f]{32}$/u);
export type GuestId = z.infer<typeof GuestIdSchema>;

const GuestTagSchema = z.string().trim().min(1).max(24);

export const GuestProfileWriteSchema = z
  .object({
    tags: z
      .array(GuestTagSchema)
      .max(GUEST_TAGS_MAX)
      .refine((tags) => new Set(tags.map((tag) => tag.toLowerCase())).size === tags.length, {
        message: 'A tag is listed twice.',
      })
      .default([]),
    note: z.string().trim().min(1).max(GUEST_NOTE_MAX).nullable().default(null),
  })
  .strict();
export type GuestProfileWrite = z.infer<typeof GuestProfileWriteSchema>;

/**
 * Email capture: an address the guest gave the restaurant, and their consent to
 * hear from it. Consent is not optional — an address captured without it is not
 * captured (PRD §12 q873).
 */
export const GuestEmailCaptureSchema = z
  .object({
    email: z.email().max(254),
    consent: z.literal(true),
  })
  .strict();
export type GuestEmailCapture = z.infer<typeof GuestEmailCaptureSchema>;

export const GuestbookQuerySchema = z
  .object({
    search: z.string().trim().min(1).max(80).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
    offset: z.coerce.number().int().min(0).default(0),
  })
  .strict();
export type GuestbookQuery = z.infer<typeof GuestbookQuerySchema>;

/** One guest in the book, as the host's list shows them. */
export const GuestbookEntrySchema = z
  .object({
    guestId: GuestIdSchema,
    /** The name they last gave. */
    name: z.string().nullable(),
    hasAccount: z.boolean(),
    history: GuestHistorySchema,
    lastSeenAt: IsoDateTimeSchema,
    tags: z.array(z.string()),
    hasNote: z.boolean(),
    emailCaptured: z.boolean(),
  })
  .strict();
export type GuestbookEntry = z.infer<typeof GuestbookEntrySchema>;

export const GUEST_VISIT_KINDS = ['reservation', 'waitlist'] as const;
export const GuestVisitKindSchema = z.enum(GUEST_VISIT_KINDS);
export type GuestVisitKind = z.infer<typeof GuestVisitKindSchema>;

/** One time the guest came, or said they would. */
export const GuestVisitSchema = z
  .object({
    kind: GuestVisitKindSchema,
    id: IdSchema,
    /** A reservation's start; a waitlist party's joining. */
    at: IsoDateTimeSchema,
    partySize: z.int(),
    status: z.string(),
    /** The note the host wrote on the seating, else on the booking. */
    visitNote: z.string().nullable(),
  })
  .strict();
export type GuestVisit = z.infer<typeof GuestVisitSchema>;

export const GuestProfileSchema = GuestbookEntrySchema.extend({
  note: z.string().nullable(),
  email: z.string().nullable(),
  emailConsentAt: IsoDateTimeSchema.nullable(),
  /** Most recent first, at most {@link GUEST_VISITS_SHOWN}. */
  visits: z.array(GuestVisitSchema),
}).strict();
export type GuestProfile = z.infer<typeof GuestProfileSchema>;

export const GUEST_VISITS_SHOWN = 20;

/** A note on one visit, written on its seating. */
export const SeatingNoteSchema = z
  .object({ note: z.string().trim().min(1).max(GUEST_NOTE_MAX).nullable() })
  .strict();
export type SeatingNote = z.infer<typeof SeatingNoteSchema>;

/*
 * ---------------------------------------------------------------------------
 * Two-way texting
 * ---------------------------------------------------------------------------
 */

/** Whose number a thread is on: a booking, a party in the line, a to-go order. */
export const GUEST_TEXT_SUBJECTS = ['reservation', 'waitlist', 'to_go'] as const;
export const GuestTextSubjectSchema = z.enum(GUEST_TEXT_SUBJECTS);
export type GuestTextSubject = z.infer<typeof GuestTextSubjectSchema>;

export const GUEST_TEXT_DIRECTIONS = ['out', 'in'] as const;
export const GuestTextDirectionSchema = z.enum(GUEST_TEXT_DIRECTIONS);
export type GuestTextDirection = z.infer<typeof GuestTextDirectionSchema>;

export const GuestTextWriteSchema = z
  .object({
    subjectType: GuestTextSubjectSchema,
    subjectId: IdSchema,
    body: z.string().trim().min(1).max(GUEST_TEXT_MAX),
  })
  .strict();
export type GuestTextWrite = z.infer<typeof GuestTextWriteSchema>;

export const GuestTextThreadQuerySchema = z
  .object({ subjectType: GuestTextSubjectSchema, subjectId: IdSchema })
  .strict();
export type GuestTextThreadQuery = z.infer<typeof GuestTextThreadQuerySchema>;

export const GuestTextSchema = z
  .object({
    id: IdSchema,
    subjectType: GuestTextSubjectSchema,
    subjectId: IdSchema,
    direction: GuestTextDirectionSchema,
    body: z.string(),
    /** Who on the team sent it; null for a reply, or once they are forgotten. */
    sentBy: IdSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type GuestText = z.infer<typeof GuestTextSchema>;

/** `guest_manager.texting`: when a thread may be written to, and how much. */
export const GuestTextingRulesSchema = z
  .object({
    /** A booking, party or order this many hours past its close takes no more texts. */
    windowHours: z.int().min(1).max(72),
    /** A reply is threaded onto the last text sent to its number within this many hours. */
    replyWindowHours: z.int().min(1).max(72),
    /** Texts one business may send per UTC day. */
    dailyCap: z.int().min(1).max(10_000),
  })
  .strict();
export type GuestTextingRules = z.infer<typeof GuestTextingRulesSchema>;

export const DEFAULT_GUEST_TEXTING_RULES: GuestTextingRules = {
  windowHours: 12,
  replyWindowHours: 24,
  dailyCap: 200,
};

/** May this subject still be texted? Open, or closed within the window. */
export function textWindowOpen(
  closedAt: Date | null,
  now: Date,
  rules: Pick<GuestTextingRules, 'windowHours'>,
): boolean {
  if (closedAt === null) return true;
  return now.getTime() - closedAt.getTime() <= rules.windowHours * 60 * MS_PER_MINUTE;
}

/*
 * ---------------------------------------------------------------------------
 * To-go orders
 * ---------------------------------------------------------------------------
 */

export const TO_GO_STATUSES = ['placed', 'ready', 'picked_up', 'cancelled'] as const;
export const ToGoStatusSchema = z.enum(TO_GO_STATUSES);
export type ToGoStatus = z.infer<typeof ToGoStatusSchema>;

const TO_GO_TRANSITIONS: Readonly<Record<ToGoStatus, readonly ToGoStatus[]>> = {
  placed: ['ready', 'picked_up', 'cancelled'],
  ready: ['picked_up', 'cancelled'],
  picked_up: [],
  cancelled: [],
};

export function canTransitionToGo(from: ToGoStatus, to: ToGoStatus): boolean {
  return TO_GO_TRANSITIONS[from].includes(to);
}

export const TO_GO_ACTIONS = ['ready', 'pick_up', 'cancel'] as const;
export const ToGoActionNameSchema = z.enum(TO_GO_ACTIONS);
export type ToGoActionName = z.infer<typeof ToGoActionNameSchema>;

export const TO_GO_ACTION_STATUS: Readonly<Record<ToGoActionName, ToGoStatus>> = {
  ready: 'ready',
  pick_up: 'picked_up',
  cancel: 'cancelled',
};

/** Still on the host stand: not collected, not cancelled. */
export function isOpenToGo(status: ToGoStatus): boolean {
  return status === 'placed' || status === 'ready';
}

export const ToGoOrderWriteSchema = z
  .object({
    guestName: z.string().trim().min(1).max(80),
    /** Where "your order is ready" goes. Without one there is no text. */
    phone: PhoneNumberSchema.nullable().default(null),
    /** What was ordered, as the host typed it — no prices (`RST-3` owns menus). */
    items: z.string().trim().min(1).max(500),
    pickupAt: IsoDateTimeSchema,
  })
  .strict();
export type ToGoOrderWrite = z.infer<typeof ToGoOrderWriteSchema>;

export const ToGoActionSchema = z.object({ action: ToGoActionNameSchema }).strict();
export type ToGoAction = z.infer<typeof ToGoActionSchema>;

export const ToGoListQuerySchema = z
  .object({
    /** The business's local date of pickup; default today. */
    date: CalendarDateSchema.optional(),
    status: ToGoStatusSchema.optional(),
  })
  .strict();
export type ToGoListQuery = z.infer<typeof ToGoListQuerySchema>;

export const ToGoOrderSchema = z
  .object({
    id: IdSchema,
    guestName: z.string().nullable(),
    guestPhone: z.string().nullable(),
    items: z.string().nullable(),
    pickupAt: IsoDateTimeSchema,
    status: ToGoStatusSchema,
    readyAt: IsoDateTimeSchema.nullable(),
    closedAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ToGoOrder = z.infer<typeof ToGoOrderSchema>;

/*
 * ---------------------------------------------------------------------------
 * The Guest Manager's settings
 * ---------------------------------------------------------------------------
 */

/** A POS adapter's key (`guest_manager.pos_providers`); `none` is the one that ships. */
export const PosProviderKeySchema = z.string().regex(/^[a-z][a-z0-9_]{1,39}$/u);
export const NO_POS_PROVIDER = 'none';

/** The latest a booking nobody arrived for may be left before it is removed. */
export const AUTO_NO_SHOW_MAX_MINUTES = 240;

export const GuestManagerSettingsSchema = z
  .object({
    /**
     * Minutes after its start a confirmed booking nobody arrived for is marked
     * a no-show on its own; `null` is off (P81: nothing marks one). Never less
     * than `reservation.no_show_grace_minutes`, which the service checks.
     */
    autoNoShowMinutes: z.int().min(0).max(AUTO_NO_SHOW_MAX_MINUTES).nullable(),
    posProvider: PosProviderKeySchema,
  })
  .strict();
export type GuestManagerSettings = z.infer<typeof GuestManagerSettingsSchema>;

export const GuestManagerSettingsWriteSchema = GuestManagerSettingsSchema;
export type GuestManagerSettingsWrite = GuestManagerSettings;

/**
 * What a business's settings form is held to (P97d): the earliest auto-remove
 * the service accepts, the POS adapters it may choose, and the texting rules its
 * threads run under — resolved exactly as the writes that enforce them resolve
 * them, so the form cannot offer what the write refuses.
 */
export const GuestManagerRulesSchema = z
  .object({
    noShowGraceMinutes: z.int().min(0),
    posProviders: z.array(PosProviderKeySchema),
    texting: GuestTextingRulesSchema,
  })
  .strict();
export type GuestManagerRules = z.infer<typeof GuestManagerRulesSchema>;

export const DEFAULT_GUEST_MANAGER_SETTINGS: GuestManagerSettings = {
  autoNoShowMinutes: null,
  posProvider: NO_POS_PROVIDER,
};

/** Is this confirmed booking past the business's auto-remove point? */
export function autoNoShowDue(
  startsAt: Date,
  now: Date,
  autoNoShowMinutes: number | null,
): boolean {
  if (autoNoShowMinutes === null) return false;
  return now.getTime() >= startsAt.getTime() + autoNoShowMinutes * MS_PER_MINUTE;
}

/*
 * ---------------------------------------------------------------------------
 * Copying a shift
 * ---------------------------------------------------------------------------
 */

/**
 * Copy a reservation shift under a new name (feature map §22 row 3 "shifts
 * (copy)"). The copy starts **inactive**, so the host can change its hours
 * before it offers a single start: a live copy would take bookings in the old
 * shift's hours the moment it existed (PRD §12 q874).
 */
export const ShiftCopySchema = z.object({ name: z.string().trim().min(1).max(60) }).strict();
export type ShiftCopy = z.infer<typeof ShiftCopySchema>;

/*
 * ---------------------------------------------------------------------------
 * The book's calendar
 * ---------------------------------------------------------------------------
 */

export const BookCalendarQuerySchema = z
  .object({ from: CalendarDateSchema, to: CalendarDateSchema })
  .strict()
  .refine((query) => query.from <= query.to, { message: '`from` is after `to`.', path: ['to'] });
export type BookCalendarQuery = z.infer<typeof BookCalendarQuerySchema>;

/** The statuses whose covers a day's figure counts: bookings that came, or still will. */
export const COVERS_COUNTED_STATUSES = [
  'confirmed',
  'arrived',
  'seated',
  'completed',
] as const satisfies readonly ReservationStatus[];

export const BookCalendarDaySchema = z
  .object({
    date: CalendarDateSchema,
    /** Bookings starting that local day, whatever became of them — except lapsed holds. */
    reservations: z.int().min(0),
    covers: z.int().min(0),
    byStatus: z.partialRecord(ReservationStatusSchema, z.int().min(1)),
    /** Accepted venue bookings (events held at the venue) starting that day. */
    venueBookings: z.int().min(0),
  })
  .strict();
export type BookCalendarDay = z.infer<typeof BookCalendarDaySchema>;

export const BookCalendarSchema = z
  .object({ timezone: z.string(), days: z.array(BookCalendarDaySchema) })
  .strict();
export type BookCalendar = z.infer<typeof BookCalendarSchema>;

/** One count row: a local date, a status, how many and how many covers. */
export interface BookCalendarCount {
  readonly date: CalendarDate;
  readonly status: ReservationStatus;
  readonly count: number;
  readonly covers: number;
}

/** Every day from `from` to `to`, a day with nothing on it included as zeros. */
export function bookCalendar(
  from: CalendarDate,
  to: CalendarDate,
  counts: readonly BookCalendarCount[],
  venueBookings: ReadonlyMap<CalendarDate, number>,
): BookCalendarDay[] {
  const days: BookCalendarDay[] = [];
  for (let date = from; date <= to; date = nextDate(date)) {
    const today = counts.filter((row) => row.date === date && row.status !== 'expired');
    const byStatus: Partial<Record<ReservationStatus, number>> = {};
    for (const row of today) byStatus[row.status] = (byStatus[row.status] ?? 0) + row.count;
    days.push({
      date,
      reservations: today
        .filter((row) => row.status !== 'held')
        .reduce((sum, row) => sum + row.count, 0),
      covers: today
        .filter((row) => (COVERS_COUNTED_STATUSES as readonly string[]).includes(row.status))
        .reduce((sum, row) => sum + row.covers, 0),
      byStatus,
      venueBookings: venueBookings.get(date) ?? 0,
    });
  }
  return days;
}

/** How many local days `from`..`to` spans, both included. */
export function calendarSpanDays(from: CalendarDate, to: CalendarDate): number {
  return (
    Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000) + 1
  );
}

function nextDate(date: CalendarDate): CalendarDate {
  const next = new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000);
  return next.toISOString().slice(0, 10);
}

/*
 * ---------------------------------------------------------------------------
 * The daily report
 * ---------------------------------------------------------------------------
 */

const CountByStatus = <T extends readonly [string, ...string[]]>(values: T) =>
  z.partialRecord(z.enum(values), z.int().min(1));

export const DailyReportQuerySchema = z.object({ date: CalendarDateSchema.optional() }).strict();
export type DailyReportQuery = z.infer<typeof DailyReportQuerySchema>;

export const DailyReportSchema = z
  .object({
    date: CalendarDateSchema,
    timezone: z.string(),
    reservations: z
      .object({
        booked: z.int().min(0),
        covers: z.int().min(0),
        byStatus: CountByStatus(RESERVATION_STATUSES),
      })
      .strict(),
    waitlist: z
      .object({
        joined: z.int().min(0),
        byStatus: CountByStatus(WAITLIST_STATUSES),
        averageQuotedMinutes: z.int().min(0).nullable(),
        /** From joining to being seated, for the parties that were. */
        averageWaitedMinutes: z.int().min(0).nullable(),
      })
      .strict(),
    seatings: z
      .object({
        count: z.int().min(0),
        covers: z.int().min(0),
        byKind: z.partialRecord(SeatingPartyKindSchema, z.int().min(1)),
        /** From sitting down to the tables being cleared, for the seatings that were. */
        averageTurnMinutes: z.int().min(0).nullable(),
        /** A seating at tables in two sections counts in each. */
        bySection: z.array(
          z
            .object({
              sectionId: IdSchema.nullable(),
              name: z.string().nullable(),
              seatings: z.int().min(1),
              covers: z.int().min(1),
            })
            .strict(),
        ),
      })
      .strict(),
    toGo: z.object({ orders: z.int().min(0), byStatus: CountByStatus(TO_GO_STATUSES) }).strict(),
    texts: z.object({ sent: z.int().min(0), received: z.int().min(0) }).strict(),
  })
  .strict();
export type DailyReport = z.infer<typeof DailyReportSchema>;

export interface DailyReportInput {
  readonly date: CalendarDate;
  readonly timezone: string;
  /** Bookings starting that local day. */
  readonly reservations: readonly {
    readonly status: ReservationStatus;
    readonly partySize: number;
  }[];
  /** Parties that joined the line that local day. */
  readonly waitlist: readonly {
    readonly status: WaitlistStatus;
    readonly quotedWaitMinutes: number | null;
    readonly joinedAt: Date;
    readonly seatedAt: Date | null;
  }[];
  /** Seatings that sat down that local day. */
  readonly seatings: readonly {
    readonly partyKind: SeatingPartyKind;
    readonly partySize: number;
    readonly seatedAt: Date;
    readonly clearedAt: Date | null;
    readonly sectionIds: readonly (string | null)[];
  }[];
  readonly sections: ReadonlyMap<string, string>;
  /** Orders for pickup that local day. */
  readonly toGo: readonly { readonly status: ToGoStatus }[];
  readonly texts: readonly { readonly direction: GuestTextDirection }[];
}

/**
 * The day at a glance (feature map §22 "daily reports"), recomputed from the
 * rows every time — nothing here is a counter that could drift. An average over
 * nothing is `null`, never `0` (the P85d rule).
 */
export function guestManagerDailyReport(input: DailyReportInput): DailyReport {
  const reservations = input.reservations.filter((row) => row.status !== 'expired');
  const seatingsBySection = new Map<string | null, { seatings: number; covers: number }>();
  for (const seating of input.seatings) {
    for (const sectionId of new Set(seating.sectionIds)) {
      const entry = seatingsBySection.get(sectionId) ?? { seatings: 0, covers: 0 };
      entry.seatings += 1;
      entry.covers += seating.partySize;
      seatingsBySection.set(sectionId, entry);
    }
  }
  const seatedParties = input.waitlist.filter((row) => row.seatedAt !== null);
  const cleared = input.seatings.filter((row) => row.clearedAt !== null);
  return {
    date: input.date,
    timezone: input.timezone,
    reservations: {
      booked: reservations.filter((row) => row.status !== 'held').length,
      covers: reservations
        .filter((row) => (COVERS_COUNTED_STATUSES as readonly string[]).includes(row.status))
        .reduce((sum, row) => sum + row.partySize, 0),
      byStatus: tally(reservations.map((row) => row.status)),
    },
    waitlist: {
      joined: input.waitlist.length,
      byStatus: tally(input.waitlist.map((row) => row.status)),
      averageQuotedMinutes: average(
        input.waitlist.flatMap((row) =>
          row.quotedWaitMinutes === null ? [] : [row.quotedWaitMinutes],
        ),
      ),
      averageWaitedMinutes: average(
        seatedParties.map((row) => minutesBetween(row.joinedAt, row.seatedAt as Date)),
      ),
    },
    seatings: {
      count: input.seatings.length,
      covers: input.seatings.reduce((sum, row) => sum + row.partySize, 0),
      byKind: tally(input.seatings.map((row) => row.partyKind)),
      averageTurnMinutes: average(
        cleared.map((row) => minutesBetween(row.seatedAt, row.clearedAt as Date)),
      ),
      bySection: [...seatingsBySection.entries()]
        .map(([sectionId, entry]) => ({
          sectionId,
          name: sectionId === null ? null : (input.sections.get(sectionId) ?? null),
          seatings: entry.seatings,
          covers: entry.covers,
        }))
        .toSorted((a, b) => b.covers - a.covers || (a.name ?? '').localeCompare(b.name ?? '')),
    },
    toGo: { orders: input.toGo.length, byStatus: tally(input.toGo.map((row) => row.status)) },
    texts: {
      sent: input.texts.filter((row) => row.direction === 'out').length,
      received: input.texts.filter((row) => row.direction === 'in').length,
    },
  };
}

function tally<T extends string>(values: readonly T[]): Partial<Record<T, number>> {
  const counts: Partial<Record<T, number>> = {};
  for (const value of values) counts[value] = (counts[value] ?? 0) + 1;
  return counts;
}

function average(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  return Math.round(values.reduce((sum, value) => sum + value, 0) / values.length);
}

function minutesBetween(from: Date, to: Date): number {
  return Math.max(0, Math.round((to.getTime() - from.getTime()) / MS_PER_MINUTE));
}
