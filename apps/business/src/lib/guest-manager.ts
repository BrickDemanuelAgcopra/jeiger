/**
 * The Guest Manager's back office, as pure vocabulary (P97d · `RST-2`; feature
 * map §22 row 3: guestbook, visit notes, email capture, two-way texting, to-go,
 * shifts (copy), calendar, daily reports, auto-remove, POS integrations).
 *
 * No `server-only`: the pages, the actions and the unit test all read it. Every
 * `FormData` reader here produces exactly what a contracts write schema accepts
 * and is tested against that schema, because a form and a reader that disagree
 * lose an answer silently (P85f).
 *
 * ## What the screens draw is the owner's table
 *
 * A to-go order offers the acts `canTransitionToGo` accepts from its status
 * (`toGoActionsFor`), swept per status in the test. A thread is opened only for
 * a subject that carries a number, because the API refuses a text without one.
 *
 * ## An empty box is no answer, never a zero or an empty string
 *
 * A note left blank is `null` (the API's "no note"), a phone left blank is
 * `null` ("no text when it is ready"), and auto-remove unticked is `null` (off)
 * whatever the minutes box says.
 */

import {
  GuestEmailCaptureSchema,
  GuestManagerSettingsWriteSchema,
  GuestProfileWriteSchema,
  GuestTextWriteSchema,
  GUEST_TEXT_SUBJECTS,
  IdSchema,
  SeatingNoteSchema,
  ShiftCopySchema,
  TO_GO_ACTIONS,
  TO_GO_ACTION_STATUS,
  ToGoOrderWriteSchema,
  addCalendarDays,
  canTransitionToGo,
  type CalendarDate,
  type GuestEmailCapture,
  type GuestManagerSettingsWrite,
  type GuestProfileWrite,
  type GuestTextSubject,
  type GuestTextWrite,
  type SeatingNote,
  type ShiftCopy,
  type ToGoActionName,
  type ToGoOrderWrite,
  type ToGoStatus,
} from '@jeiger/contracts';

import { failure, fromZod } from '@/actions/action-result';
import { instantFromLocal } from '@/lib/business-page-form';
import type { FormParse } from '@/lib/reservation-form';

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

function orNull(value: string): string | null {
  return value.length === 0 ? null : value;
}

function refused<T>(path: string, message: string): FormParse<T> {
  return {
    ok: false,
    failure: failure(message, {
      fieldErrors: [{ path, code: 'invalid', message }],
      code: 'validation_failed',
    }),
  };
}

/* -------------------------------------------------------------- guestbook */

/**
 * Tags are typed as one comma-separated line — a host adds "VIP, allergy" in
 * one go — and each is trimmed; an empty piece between two commas is nothing.
 */
export function tagsFromLine(line: string): string[] {
  return line
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
}

export function parseGuestProfileForm(form: FormData): FormParse<GuestProfileWrite> {
  const parsed = GuestProfileWriteSchema.safeParse({
    tags: tagsFromLine(text(form, 'tags')),
    note: orNull(text(form, 'note')),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'Check the tags and the note.') };
}

/**
 * Email capture: the address and the box that says the guest agreed. An
 * unticked box is not `consent: false` sent to be refused — the address is not
 * captured, and the form says why (PRD §12 q873).
 */
export function parseEmailCaptureForm(form: FormData): FormParse<GuestEmailCapture> {
  if (form.get('consent') !== 'on') {
    return refused('consent', 'Only keep an address the guest agreed to hear from you at.');
  }
  const parsed = GuestEmailCaptureSchema.safeParse({ email: text(form, 'email'), consent: true });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'That is not an email address.') };
}

/** A note on one visit; an empty box removes it. */
export function parseVisitNoteForm(form: FormData): FormParse<SeatingNote> {
  const parsed = SeatingNoteSchema.safeParse({ note: orNull(text(form, 'note')) });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'That note is too long.') };
}

/** `?q=` and `?offset=` on the guestbook, each narrowed to what the route accepts. */
export function guestbookQueryOf(query: Readonly<Record<string, string | string[] | undefined>>): {
  readonly search: string | undefined;
  readonly offset: number;
} {
  const raw = query['q'];
  const search = typeof raw === 'string' ? raw.trim().slice(0, 80) : '';
  const offsetRaw = query['offset'];
  const offset =
    typeof offsetRaw === 'string' && /^\d{1,6}$/u.test(offsetRaw)
      ? Number.parseInt(offsetRaw, 10)
      : 0;
  return { search: search.length === 0 ? undefined : search, offset };
}

/** The guestbook's page size; the route allows up to 100. */
export const GUESTBOOK_PAGE_SIZE = 50;

/* ------------------------------------------------------------------ texts */

export interface TextSubject {
  readonly subjectType: GuestTextSubject;
  readonly subjectId: string;
}

/**
 * The thread a `?subject=&id=` pair names, or `null`: a closed list and an id,
 * so a hand-edited URL is "choose somebody to text" rather than a 400.
 */
export function textSubjectOf(
  query: Readonly<Record<string, string | string[] | undefined>>,
): TextSubject | null {
  const subject = query['subject'];
  const id = query['id'];
  if (typeof subject !== 'string' || typeof id !== 'string') return null;
  if (!(GUEST_TEXT_SUBJECTS as readonly string[]).includes(subject)) return null;
  if (!IdSchema.safeParse(id).success) return null;
  return { subjectType: subject as GuestTextSubject, subjectId: id };
}

/** The Texts tab's address for one thread — every "Text" link on the other tabs uses it. */
export function textThreadPath(businessId: string, subject: TextSubject): string {
  const params = new URLSearchParams({ subject: subject.subjectType, id: subject.subjectId });
  return `/b/${encodeURIComponent(businessId)}/reservations/texts?${params.toString()}`;
}

export function parseGuestTextForm(form: FormData): FormParse<GuestTextWrite> {
  const parsed = GuestTextWriteSchema.safeParse({
    subjectType: text(form, 'subjectType'),
    subjectId: text(form, 'subjectId'),
    body: text(form, 'body'),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'Write the message first.') };
}

/* ------------------------------------------------------------------ to-go */

/** What the host may do to an order in this status: the owner's transition table. */
export function toGoActionsFor(status: ToGoStatus): ToGoActionName[] {
  return TO_GO_ACTIONS.filter((action) => canTransitionToGo(status, TO_GO_ACTION_STATUS[action]));
}

/**
 * A to-go order. The pickup is a wall clock in the **listing's** zone, read by
 * the action from the listing rather than trusted from the browser.
 */
export function parseToGoForm(form: FormData, timezone: string | null): FormParse<ToGoOrderWrite> {
  const pickup = instantFromLocal(text(form, 'pickupAt'), timezone);
  if (pickup === null || pickup === undefined) {
    return refused('pickupAt', 'When will they collect it?');
  }
  const parsed = ToGoOrderWriteSchema.safeParse({
    guestName: text(form, 'guestName'),
    phone: orNull(text(form, 'phone')),
    items: text(form, 'items'),
    pickupAt: pickup.toISOString(),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'Check the order and try again.') };
}

/* --------------------------------------------------------------- settings */

/**
 * Auto-remove is a tick box and a number: unticked is `null` (off) whatever the
 * number says, so turning it off never needs the box emptied first.
 */
export function parseGuestManagerSettingsForm(
  form: FormData,
): FormParse<GuestManagerSettingsWrite> {
  let autoNoShowMinutes: number | null = null;
  if (form.get('autoNoShow') === 'on') {
    const raw = text(form, 'autoNoShowMinutes');
    if (!/^\d{1,3}$/u.test(raw)) {
      return refused('autoNoShowMinutes', 'How many minutes after the start?');
    }
    autoNoShowMinutes = Number.parseInt(raw, 10);
  }
  const parsed = GuestManagerSettingsWriteSchema.safeParse({
    autoNoShowMinutes,
    posProvider: text(form, 'posProvider'),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'Check the settings and try again.') };
}

/* ------------------------------------------------------------------ shifts */

export function parseShiftCopyForm(form: FormData): FormParse<ShiftCopy> {
  const parsed = ShiftCopySchema.safeParse({ name: text(form, 'name') });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'Name the copy.') };
}

/* ---------------------------------------------------------------- calendar */

const MONTH = /^(\d{4})-(\d{2})$/u;

/** The month a `?month=YYYY-MM` names, or the month `today` is in. */
export function monthFromParam(value: string | undefined, today: CalendarDate): string {
  const match = value === undefined ? null : MONTH.exec(value);
  if (match === null) return today.slice(0, 7);
  const month = Number.parseInt(match[2] ?? '0', 10);
  return month >= 1 && month <= 12 ? (value as string) : today.slice(0, 7);
}

/** The first and last local dates of a `YYYY-MM` month — always within the route's 62 days. */
export function monthSpan(month: string): {
  readonly from: CalendarDate;
  readonly to: CalendarDate;
} {
  const [year = '1970', mm = '01'] = month.split('-');
  const from = `${year}-${mm}-01`;
  const nextMonth =
    mm === '12'
      ? `${String(Number.parseInt(year, 10) + 1).padStart(4, '0')}-01-01`
      : `${year}-${String(Number.parseInt(mm, 10) + 1).padStart(2, '0')}-01`;
  return { from, to: addCalendarDays(nextMonth, -1) };
}

/** The `YYYY-MM` before or after `month`. */
export function shiftMonth(month: string, by: -1 | 1): string {
  const [year = '1970', mm = '01'] = month.split('-');
  const index = Number.parseInt(year, 10) * 12 + (Number.parseInt(mm, 10) - 1) + by;
  const nextYear = Math.floor(index / 12);
  return `${String(nextYear).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`;
}

/**
 * Blank cells before the first of the month in a Monday-first week, so the
 * grid's columns are weekdays. The weekday of a calendar date does not depend
 * on any zone, so it is read at UTC noon.
 */
export function leadingBlanks(from: CalendarDate): number {
  const weekday = new Date(`${from}T12:00:00Z`).getUTCDay();
  return (weekday + 6) % 7;
}
