/**
 * Reading the Reservations console's forms (P81b · `RST-1`).
 *
 * Pure and client-importable: the actions parse with these, and the unit test
 * exercises them without a browser or an API. The interesting mistakes are all
 * here — a row grid that loses the third seating area, a policy that says it
 * charges a fee and names no currency, a party-duration ladder that skips a
 * size — and every one of them is something the contracts schema would refuse
 * on the wire. Refusing it here as well is not duplication: it is the
 * difference between a message beside the field and a round trip that answers
 * "invalid".
 *
 * ## The row grids
 *
 * Shifts, seating areas and party durations are lists a business edits in
 * place, and all three are saved whole — `PUT` replaces, and a row left out is
 * deleted (an area is *retired*, because a booking still names where it sat).
 * So the field naming carries an index, a deleted row is one whose name is
 * blank rather than a row that has vanished, and the indices are stable across
 * a save because the grid renders a fixed number of rows.
 *
 * ## What is deliberately not checked here
 *
 * The platform's own bounds — the largest party the platform takes, the
 * longest notice, how far ahead — are config rows resolved per region
 * (`reservation.booking_rules`), and the API answers `invalid` naming the
 * field that broke one. A copy of those numbers here would be a second source
 * of truth that is wrong in every region but one.
 */

import {
  CancellationPolicySchema,
  RESERVATION_CARD_RULES,
  ReservationAreaListWriteSchema,
  ReservationSettingsWriteSchema,
  ReservationShiftListWriteSchema,
  type CancellationPolicy,
  type ReservationAreaWrite,
  type ReservationSettingsWrite,
  type ReservationShiftWrite,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, type ActionFailure } from '@/actions/action-result';
import { parseWeeklyHours } from '@/lib/hours-form';

export type FormParse<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly failure: ActionFailure };

/** How many rows each grid renders. Well under the schemas' own maxima. */
export const MAX_SHIFT_ROWS = 6;
export const MAX_AREA_ROWS = 12;
export const MAX_DURATION_ROWS = 6;

/** The field prefix one shift's weekly grid uses. Shared with the component. */
export function shiftFieldPrefix(index: number): string {
  return `shift-${String(index)}-`;
}

/* ------------------------------------------------------------- primitives */

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** A checkbox: present is on. An unchecked box sends nothing at all. */
function flag(form: FormData, name: string): boolean {
  return form.get(name) !== null;
}

/**
 * A whole number, or `null` for an empty box.
 *
 * `null` is meaningful in three of these fields — "follow the platform's
 * interval", "no longer notice than the platform's", "no maximum party for
 * this area" — so an empty box has to be distinguishable from a zero. It
 * answers `undefined` for text that is not a number at all, which the caller
 * turns into a field error naming the box.
 */
function integer(form: FormData, name: string): number | null | undefined {
  const raw = text(form, name);
  if (raw.length === 0) return null;
  if (!/^-?\d+$/u.test(raw)) return undefined;
  return Number.parseInt(raw, 10);
}

function fieldError(path: string, message: string): ActionFailure {
  return failure(message, {
    fieldErrors: [{ path, code: 'invalid', message }],
    code: 'validation_failed',
  });
}

/* ---------------------------------------------------------------- settings */

/**
 * The terms: whether bookings and the line are open at all, party sizes, how
 * long a table is kept, the notice and the window, and the policy.
 */
export function parseSettings(form: FormData): FormParse<ReservationSettingsWrite> {
  const durations: { maxParty: number; minutes: number }[] = [];
  for (let index = 0; index < MAX_DURATION_ROWS; index += 1) {
    const partyRaw = text(form, `duration-${String(index)}-maxParty`);
    const minutesRaw = text(form, `duration-${String(index)}-minutes`);
    // A row whose party size is blank was cleared; that is how one is deleted.
    if (partyRaw.length === 0 && minutesRaw.length === 0) continue;

    const maxParty = integer(form, `duration-${String(index)}-maxParty`);
    const minutes = integer(form, `duration-${String(index)}-minutes`);
    if (maxParty === undefined || maxParty === null) {
      return {
        ok: false,
        failure: fieldError(`duration-${String(index)}-maxParty`, 'Give a party size.'),
      };
    }
    if (minutes === undefined || minutes === null) {
      return {
        ok: false,
        failure: fieldError(`duration-${String(index)}-minutes`, 'Give a length in minutes.'),
      };
    }
    durations.push({ maxParty, minutes });
  }

  const policy = parsePolicy(form);
  if (!policy.ok) return policy;

  const numbers = {
    intervalMinutes: integer(form, 'intervalMinutes'),
    minParty: integer(form, 'minParty'),
    maxParty: integer(form, 'maxParty'),
    minNoticeMinutes: integer(form, 'minNoticeMinutes'),
    maxDaysAhead: integer(form, 'maxDaysAhead'),
  };
  for (const [name, value] of Object.entries(numbers)) {
    if (value === undefined)
      return { ok: false, failure: fieldError(name, 'Give a whole number.') };
  }

  const parsed = ReservationSettingsWriteSchema.safeParse({
    accepting: flag(form, 'accepting'),
    waitlistOpen: flag(form, 'waitlistOpen'),
    intervalMinutes: numbers.intervalMinutes,
    // `minParty`/`maxParty` are required by the schema; a blank box reaches it
    // as null and earns the schema's own message rather than a second one here.
    minParty: numbers.minParty,
    maxParty: numbers.maxParty,
    durations,
    minNoticeMinutes: numbers.minNoticeMinutes,
    maxDaysAhead: numbers.maxDaysAhead,
    policy: policy.data,
  });

  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'Check the booking terms and try again.') };
}

/**
 * The cancellation policy (feature map §22 "cancellation policy",
 * "credit-card hold", "no-show tracking").
 *
 * Fees are taken in **major units** from the form and stored in minor, because
 * a restaurant types "20" and means twenty pounds. Money is integer minor
 * units everywhere below this line — CLAUDE.md's rule — and the conversion is
 * the one place a decimal is allowed to exist.
 */
export function parsePolicy(form: FormData): FormParse<CancellationPolicy> {
  const lateCancel = money(form, 'policy-lateCancelFee');
  if (!lateCancel.ok) return lateCancel;
  const noShow = money(form, 'policy-noShowFee');
  if (!noShow.ok) return noShow;

  const freeCancelMinutes = integer(form, 'policy-freeCancelMinutes');
  if (freeCancelMinutes === undefined) {
    return { ok: false, failure: fieldError('policy-freeCancelMinutes', 'Give a whole number.') };
  }

  const cardRequired = text(form, 'policy-cardRequired');
  if (!RESERVATION_CARD_RULES.includes(cardRequired as (typeof RESERVATION_CARD_RULES)[number])) {
    return { ok: false, failure: fieldError('policy-cardRequired', 'Choose when a card is held.') };
  }

  const currency = text(form, 'policy-currency').toUpperCase();
  const fromParty = integer(form, 'policy-cardRequiredFromParty');
  if (fromParty === undefined) {
    return { ok: false, failure: fieldError('policy-cardRequiredFromParty', 'Give a party size.') };
  }

  const parsed = CancellationPolicySchema.safeParse({
    freeCancelMinutes: freeCancelMinutes ?? 0,
    lateCancelFeeMinorPerPerson: lateCancel.data,
    noShowFeeMinorPerPerson: noShow.data,
    currency: currency.length === 0 ? null : currency,
    cardRequired,
    // The schema refuses a party size on a rule that does not ask for one, so
    // a value left in the box after switching back to "never" is dropped here
    // rather than being an error about a box the form has hidden.
    cardRequiredFromParty: cardRequired === 'from_party' ? fromParty : null,
  });

  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'Check the cancellation policy and try again.') };
}

/** A major-unit amount as integer minor units. Blank is nothing owed. */
function money(form: FormData, name: string): FormParse<number> {
  const raw = text(form, name);
  if (raw.length === 0) return { ok: true, data: 0 };
  if (!/^\d+(?:\.\d{1,2})?$/u.test(raw)) {
    return { ok: false, failure: fieldError(name, 'Give an amount, like 20 or 20.00.') };
  }
  const [whole = '0', fraction = ''] = raw.split('.');
  const minor = Number.parseInt(whole, 10) * 100 + Number.parseInt(fraction.padEnd(2, '0'), 10);
  return { ok: true, data: minor };
}

/** Minor units back into the box a business typed them in. */
export function toMajorUnits(minor: number): string {
  return minor === 0 ? '' : (minor / 100).toFixed(2);
}

/* ------------------------------------------------------------------ shifts */

/** The whole list. A row whose name is blank is one that was deleted. */
export function parseShifts(form: FormData): FormParse<{ shifts: ReservationShiftWrite[] }> {
  const shifts: unknown[] = [];

  for (let index = 0; index < MAX_SHIFT_ROWS; index += 1) {
    const name = text(form, `shift-${String(index)}-name`);
    if (name.length === 0) continue;

    const windows = parseWeeklyHours(form, shiftFieldPrefix(index));
    if (!windows.ok) return { ok: false, failure: windows.failure };

    const intervalMinutes = integer(form, `shift-${String(index)}-intervalMinutes`);
    const maxParty = integer(form, `shift-${String(index)}-maxParty`);
    if (intervalMinutes === undefined || maxParty === undefined) {
      return {
        ok: false,
        failure: fieldError(
          `shift-${String(index)}-${intervalMinutes === undefined ? 'intervalMinutes' : 'maxParty'}`,
          'Give a whole number, or leave it empty.',
        ),
      };
    }

    const id = text(form, `shift-${String(index)}-id`);
    shifts.push({
      ...(id.length === 0 ? {} : { id }),
      name,
      windows: windows.hours,
      intervalMinutes,
      maxParty,
      active: flag(form, `shift-${String(index)}-active`),
    });
  }

  const parsed = ReservationShiftListWriteSchema.safeParse({ shifts });
  return parsed.success
    ? { ok: true, data: parsed.data as { shifts: ReservationShiftWrite[] } }
    : { ok: false, failure: fromZod(parsed.error, 'Check the shifts and try again.') };
}

/* ------------------------------------------------------------------- areas */

export function parseAreas(form: FormData): FormParse<{ areas: ReservationAreaWrite[] }> {
  const areas: unknown[] = [];

  for (let index = 0; index < MAX_AREA_ROWS; index += 1) {
    const name = text(form, `area-${String(index)}-name`);
    if (name.length === 0) continue;

    const covers = integer(form, `area-${String(index)}-covers`);
    const minParty = integer(form, `area-${String(index)}-minParty`);
    const maxParty = integer(form, `area-${String(index)}-maxParty`);
    if (covers === undefined || covers === null) {
      return { ok: false, failure: fieldError(`area-${String(index)}-covers`, 'Give the covers.') };
    }
    if (minParty === undefined || maxParty === undefined) {
      return {
        ok: false,
        failure: fieldError(
          `area-${String(index)}-${minParty === undefined ? 'minParty' : 'maxParty'}`,
          'Give a whole number, or leave it empty.',
        ),
      };
    }

    const id = text(form, `area-${String(index)}-id`);
    areas.push({
      ...(id.length === 0 ? {} : { id }),
      name,
      covers,
      minParty: minParty ?? 1,
      maxParty,
      // The order they are typed in is the order they are shown in, so a
      // restaurant can put the dining room above the terrace.
      sortOrder: index,
      active: flag(form, `area-${String(index)}-active`),
    });
  }

  const parsed = ReservationAreaListWriteSchema.safeParse({ areas });
  return parsed.success
    ? { ok: true, data: parsed.data as { areas: ReservationAreaWrite[] } }
    : { ok: false, failure: fromZod(parsed.error, 'Check the seating areas and try again.') };
}

/* --------------------------------------------- a booking taken by phone */

/**
 * What the front of house types when somebody rings up.
 *
 * The date and time are the **venue's** wall clock, so they are combined into
 * an instant with the listing's own zone rather than the browser's — a host in
 * one city taking bookings for a restaurant in another would otherwise write
 * every booking several hours out. The zone is passed in because this module
 * reads nothing.
 */
export const HostBookingFormSchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/u, 'Expected YYYY-MM-DD'),
    time: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u, 'Expected HH:MM'),
    partySize: z.int().min(1).max(100),
    areaId: z.uuid().nullable(),
    guaranteeArea: z.boolean(),
    guestName: z.string().trim().min(1).max(80),
    phone: z.string().trim().min(1).max(32).nullable(),
    email: z.email().max(254).nullable(),
    specialRequests: z.string().trim().min(1).max(500).nullable(),
  })
  .strict();
export type HostBookingForm = z.infer<typeof HostBookingFormSchema>;

export function parseHostBooking(form: FormData): FormParse<HostBookingForm> {
  const partySize = integer(form, 'partySize');
  if (partySize === undefined || partySize === null) {
    return { ok: false, failure: fieldError('partySize', 'How many people?') };
  }

  const areaId = text(form, 'areaId');
  const phone = text(form, 'phone');
  const email = text(form, 'email');
  const requests = text(form, 'specialRequests');

  const parsed = HostBookingFormSchema.safeParse({
    date: text(form, 'date'),
    time: text(form, 'time'),
    partySize,
    areaId: areaId.length === 0 ? null : areaId,
    guaranteeArea: flag(form, 'guaranteeArea'),
    guestName: text(form, 'guestName'),
    phone: phone.length === 0 ? null : phone,
    email: email.length === 0 ? null : email,
    specialRequests: requests.length === 0 ? null : requests,
  });

  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'Check the booking and try again.') };
}
