/**
 * Attendee QR codes, the scanner window and attendance — `RSVP-3` (P86a ·
 * TASK-086a; feature map §14 row 4; ADR-103).
 *
 * > "QR ticket, unique attendee QR, scanner (1h before → 24h after), manual
 * > check-in, statuses (checked-in / no-show / not coming), bulk updates,
 * > attendance history, retention"
 *
 * ## Attendance is not an RSVP status
 *
 * The three "statuses" the feature map lists span two different questions, and
 * they are kept apart (PRD §12 q636). **"Not coming" is an answer** — the
 * existing `rsvps.status = 'not_going'`, which the person writes. **"Checked
 * in" and "no-show" are what happened** — `rsvps.attendance`, which only an
 * organizer or a scan writes, and which is `null` until somebody says. Folding
 * them into one column would make "said yes and did not turn up" unsayable,
 * which is the one thing a no-show record exists to say.
 *
 * ## The window is a pure function
 *
 * The API refuses a scan outside it and every surface has to draw the same
 * boundary — a scanner that opens a minute before the server would is a queue
 * of people being told "not yet" by a screen that said "ready".
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

const MS_PER_MINUTE = 60_000;

/* --------------------------------------------------------------- attendance */

/**
 * What happened, as against what the person said.
 *
 * `null` (no row here) is "nobody has said", which is the state of every RSVP
 * before an organizer scans or marks anything — and is deliberately not a
 * third value: "we do not know" and "they did not come" are different, and a
 * console that showed every unscanned attendee as a no-show would libel an
 * event nobody ran a scanner at.
 */
export const ATTENDANCE_STATUSES = ['checked_in', 'no_show'] as const;
export const AttendanceStatusSchema = z.enum(ATTENDANCE_STATUSES);
export type AttendanceStatus = z.infer<typeof AttendanceStatusSchema>;

/** How an attendance row came to be written. */
export const CHECK_IN_METHODS = ['qr', 'manual', 'bulk'] as const;
export const CheckInMethodSchema = z.enum(CHECK_IN_METHODS);
export type CheckInMethod = z.infer<typeof CheckInMethodSchema>;

/**
 * What the history records. `undone` is an organizer clearing a mistake: the
 * `rsvps.attendance` column goes back to `null` and the log keeps both the
 * original entry and its reversal, because a check-in that can be silently
 * erased is not a record of anything.
 */
export const CHECK_IN_ACTIONS = ['checked_in', 'no_show', 'undone'] as const;
export const CheckInActionSchema = z.enum(CHECK_IN_ACTIONS);
export type CheckInAction = z.infer<typeof CheckInActionSchema>;

/* ------------------------------------------------------------- the QR token */

/**
 * The shape a minted attendee token has — anything else is refused before a
 * lookup. The ADR-054 recipe every other bearer credential on the platform
 * uses: 256 bits from the CSPRNG, base64url, only the SHA-256 stored.
 */
export function looksLikeAttendeeToken(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{43}$/u.test(value);
}

/* -------------------------------------------------------- drawing the code */

/**
 * **The QR carries the bare token and nothing else** (P86c).
 *
 * The tempting alternative is a URL — `https://jeiger.app/check-in?t=…` — so
 * that a generic camera app "does something". That is precisely what must not
 * happen: the token is a bearer credential, and a URL puts it in an address
 * bar, a browser history entry, a `Referer` and whatever the phone syncs. A
 * bare 43-character string is inert to every scanner but the one that knows
 * what to do with it, which is the organizer's, which is signed in.
 *
 * The scanner therefore accepts a scanned string only where
 * {@link looksLikeAttendeeToken} does, and sends it to
 * `POST /events/:id/check-ins` unchanged.
 */
export const ATTENDEE_QR_ECC = 'M';

/**
 * The quiet zone is drawn by the surface, in its own units, rather than as
 * modules — a border encoded into the matrix scales with the code and a
 * padded container does not.
 */
export const ATTENDEE_QR_BORDER = 0;

/**
 * A QR matrix as one SVG path.
 *
 * Both clients draw the same code, from the same encoder, and both need it as
 * path data rather than as a grid of elements: `react-native-svg` and the DOM
 * take the same `d` syntax, and one thousand `<rect>`s is one thousand nodes
 * in a list cell. A second copy of this arithmetic could only ever disagree
 * with the first (the P56 rule), and it is drawn at a door where disagreeing
 * means somebody is not let in.
 *
 * One `M x y h1 v1 h-1 z` per dark module, in matrix units: the caller sets
 * `viewBox="0 0 size size"` and scales.
 */
export function qrPathData(modules: readonly (readonly boolean[])[]): string {
  const parts: string[] = [];
  for (const [y, row] of modules.entries()) {
    for (const [x, dark] of row.entries()) {
      if (dark) parts.push(`M${x} ${y}h1v1h-1z`);
    }
  }
  return parts.join('');
}

/* ----------------------------------------------------------------- window */

export interface CheckInWindow {
  readonly opensAt: Date;
  readonly closesAt: Date;
}

/**
 * When the scanner works: `opensBeforeMinutes` before the event starts until
 * `closesAfterMinutes` after it **ends**.
 *
 * Measured from the end rather than the start (PRD §12 q637) because the
 * document's "24h after" is about the day after the event, and a ten-hour
 * festival measured from its start would close its scanner fourteen hours after
 * the last guest left. An event with no duration ends when it starts, which is
 * the only reading available for one that never said how long it runs.
 *
 * Returns `null` for an event with no start: there is no window around nothing.
 */
export function checkInWindow(
  startsAt: Date | null,
  durationMin: number | null,
  opensBeforeMinutes: number,
  closesAfterMinutes: number,
): CheckInWindow | null {
  if (startsAt === null) return null;
  const endsAt = startsAt.getTime() + Math.max(0, durationMin ?? 0) * MS_PER_MINUTE;
  return {
    opensAt: new Date(startsAt.getTime() - Math.max(0, opensBeforeMinutes) * MS_PER_MINUTE),
    closesAt: new Date(endsAt + Math.max(0, closesAfterMinutes) * MS_PER_MINUTE),
  };
}

/** Whether `now` is inside the window. Both ends are inclusive. */
export function isWithinCheckInWindow(window: CheckInWindow | null, now: Date): boolean {
  if (window === null) return false;
  const at = now.getTime();
  return at >= window.opensAt.getTime() && at <= window.closesAt.getTime();
}

/* ------------------------------------------------------------- wire shapes */

/** What a check-in scan sends: the token off the attendee's screen. */
export const CheckInScanSchema = z.object({ token: z.string().min(1).max(200) }).strict();
export type CheckInScan = z.infer<typeof CheckInScanSchema>;

/**
 * Manual and bulk are one request with one or many accounts — feature map §14's
 * "manual check-in" and "bulk updates" are the same decision applied to a
 * different number of people, and two routes would be two places for the window
 * rule to drift apart.
 */
export const AttendanceWriteSchema = z
  .object({
    userIds: z.array(IdSchema).min(1).max(500),
    /** `null` clears a mistake and writes an `undone` row to the history. */
    status: AttendanceStatusSchema.nullable(),
  })
  .strict();
export type AttendanceWrite = z.infer<typeof AttendanceWriteSchema>;

/** The attendee's own QR, handed over once and replaced by the next ask. */
export const AttendeeQrSchema = z
  .object({
    eventId: IdSchema,
    /** The token itself. Never stored in this shape and never logged. */
    token: z.string(),
    issuedAt: IsoDateTimeSchema,
    /** When a scanner will accept it; null when the event has no start. */
    opensAt: IsoDateTimeSchema.nullable(),
    closesAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type AttendeeQr = z.infer<typeof AttendeeQrSchema>;

/** One attendee's attendance, as the organizer's list carries it. */
export const AttendanceRowSchema = z
  .object({
    userId: IdSchema,
    displayName: z.string().nullable(),
    /** The RSVP behind it: `going` or `maybe`. */
    rsvpStatus: z.string(),
    guests: z.int().min(0),
    attendance: AttendanceStatusSchema.nullable(),
    attendanceAt: IsoDateTimeSchema.nullable(),
    method: CheckInMethodSchema.nullable(),
  })
  .strict();
export type AttendanceRow = z.infer<typeof AttendanceRowSchema>;

export const AttendanceListSchema = z
  .object({
    eventId: IdSchema,
    /** Null when the event has no start — the scanner has no window to open. */
    opensAt: IsoDateTimeSchema.nullable(),
    closesAt: IsoDateTimeSchema.nullable(),
    scannerOpen: z.boolean(),
    checkedInCount: z.int().min(0),
    noShowCount: z.int().min(0),
    /** Listed attendees nobody has said anything about yet. */
    undecidedCount: z.int().min(0),
    rows: z.array(AttendanceRowSchema),
  })
  .strict();
export type AttendanceList = z.infer<typeof AttendanceListSchema>;

/** One line of somebody's own attendance history (`GET /me/attendance`). */
export const AttendanceHistoryRowSchema = z
  .object({
    eventId: IdSchema,
    attendance: AttendanceStatusSchema,
    attendanceAt: IsoDateTimeSchema,
  })
  .strict();
export type AttendanceHistoryRow = z.infer<typeof AttendanceHistoryRowSchema>;

export const AttendanceHistorySchema = z
  .object({ items: z.array(AttendanceHistoryRowSchema), total: z.int().min(0) })
  .strict();
export type AttendanceHistory = z.infer<typeof AttendanceHistorySchema>;

/** One row of §40's *RSVPs & Attendance ▸ QR Check-ins* and *▸ No-shows*. */
export const AdminAttendanceRowSchema = z
  .object({
    eventId: IdSchema,
    userId: IdSchema,
    displayName: z.string().nullable(),
    attendance: AttendanceStatusSchema,
    attendanceAt: IsoDateTimeSchema,
    method: CheckInMethodSchema.nullable(),
  })
  .strict();
export type AdminAttendanceRow = z.infer<typeof AdminAttendanceRowSchema>;

export const AdminAttendanceListSchema = z
  .object({ items: z.array(AdminAttendanceRowSchema), total: z.int().min(0) })
  .strict();
export type AdminAttendanceList = z.infer<typeof AdminAttendanceListSchema>;

/** The refusal codes check-in answers with. */
export const ATTENDANCE_ERROR_CODES = [
  'checkin_unavailable',
  'checkin_not_open',
  'checkin_closed',
  'checkin_unknown_token',
  'checkin_not_attending',
] as const;
export type AttendanceErrorCode = (typeof ATTENDANCE_ERROR_CODES)[number];
