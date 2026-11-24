/**
 * The rain-check forms' controls and readers — TASK-243f (`RST-7`; ADR-181 §5).
 *
 * An amount worth money is read in the currency the action re-read from the
 * API by the parser printed prices use; places and minutes are whole numbers.
 * Dates are the venue's wall clock in its zone (an expiry date is the end of
 * that day; a closure is a day with a start and an end time). A box that
 * cannot be read is a field error on that box.
 */

import {
  fieldErrorsFromZod,
  parsePrintedPrice,
  VenueRainCheckClosureSchema,
  VenueRainCheckIssueSchema,
  VenueRainCheckRedeemSchema,
  zonedLocalToIso,
  type FieldError,
  type VenueRainCheckClosure,
  type VenueRainCheckIssue,
  type VenueRainCheckRedeem,
  type VenueRainCheckUnit,
} from '@jeiger/contracts';

export const RAIN_CHECK_CONTROL = {
  kind: 'kind',
  reason: 'reason',
  unit: 'unit',
  amount: 'amount',
  restrictions: 'restrictions',
  expires: 'expires',
  closureDate: 'closureDate',
  closureFrom: 'closureFrom',
  closureTo: 'closureTo',
} as const;

export type RainCheckRead<T> =
  | { readonly ok: true; readonly write: T }
  | { readonly ok: false; readonly fieldErrors: FieldError[] };

const text = (form: FormData, name: string): string => String(form.get(name) ?? '').trim();

const AMOUNT_HELP: Record<VenueRainCheckUnit, string> = {
  value: 'Write the amount as it would be printed, for example 2500.00.',
  places: 'Write a whole number of places, 1 or more.',
  minutes: 'Write a whole number of minutes, 1 or more.',
};

/** An amount in a check's unit: minor units of `currency`, places or minutes. */
export function rainCheckAmountOf(
  raw: string,
  unit: VenueRainCheckUnit,
  currency: string | null,
): number | null {
  if (raw === '') return null;
  if (unit === 'value') {
    if (currency === null) return null;
    const minor = parsePrintedPrice(raw, currency);
    return minor === null || minor <= 0 ? null : minor;
  }
  if (!/^\d{1,9}$/u.test(raw)) return null;
  const whole = Number(raw);
  return whole >= 1 ? whole : null;
}

function expiryOf(form: FormData, timezone: string, problems: FieldError[]): string {
  const date = text(form, RAIN_CHECK_CONTROL.expires);
  const iso = date === '' ? undefined : zonedLocalToIso({ date, time: '23:59' }, timezone);
  if (iso === undefined) {
    problems.push({
      path: RAIN_CHECK_CONTROL.expires,
      code: 'required',
      message: 'Choose the last day it can be used.',
    });
    return '';
  }
  return iso;
}

function restrictionsOf(form: FormData): string | null {
  const value = text(form, RAIN_CHECK_CONTROL.restrictions);
  return value === '' ? null : value;
}

function worded<T>(
  parsed:
    | { success: true; data: T }
    | { success: false; error: Parameters<typeof fieldErrorsFromZod>[0] },
): RainCheckRead<T> {
  if (parsed.success) return { ok: true, write: parsed.data };
  return {
    ok: false,
    fieldErrors: fieldErrorsFromZod(parsed.error).map(({ path, code, message }) => ({
      path: controlOf(path),
      code,
      message,
    })),
  };
}

/** One check issued by hand. */
export function parseRainCheckIssueForm(
  form: FormData,
  currency: string | null,
  timezone: string,
): RainCheckRead<VenueRainCheckIssue> {
  const problems: FieldError[] = [];
  const unit = text(form, RAIN_CHECK_CONTROL.unit);
  const known = unit === 'value' || unit === 'places' || unit === 'minutes';
  const amount = known
    ? rainCheckAmountOf(text(form, RAIN_CHECK_CONTROL.amount), unit, currency)
    : null;
  if (known && amount === null) {
    problems.push({
      path: RAIN_CHECK_CONTROL.amount,
      code: 'invalid',
      message:
        unit === 'value' && currency === null
          ? 'Set the venue’s pricing currency on the Venue page first, or give places or minutes.'
          : AMOUNT_HELP[unit],
    });
  }
  const expiresAt = expiryOf(form, timezone, problems);
  if (problems.length > 0) return { ok: false, fieldErrors: problems };
  return worded(
    VenueRainCheckIssueSchema.safeParse({
      kind: text(form, RAIN_CHECK_CONTROL.kind),
      reason: text(form, RAIN_CHECK_CONTROL.reason),
      unit,
      amount,
      restrictions: restrictionsOf(form),
      expiresAt,
    }),
  );
}

/** A closure: one day, from a time to a time, in the venue's zone. */
export function parseRainCheckClosureForm(
  form: FormData,
  timezone: string,
): RainCheckRead<VenueRainCheckClosure> {
  const problems: FieldError[] = [];
  const date = text(form, RAIN_CHECK_CONTROL.closureDate);
  const from = zonedLocalToIso(
    { date, time: text(form, RAIN_CHECK_CONTROL.closureFrom) },
    timezone,
  );
  const to = zonedLocalToIso({ date, time: text(form, RAIN_CHECK_CONTROL.closureTo) }, timezone);
  if (from === undefined || to === undefined) {
    problems.push({
      path: RAIN_CHECK_CONTROL.closureDate,
      code: 'required',
      message: 'Give the day the venue closed, and from when to when.',
    });
  }
  const expiresAt = expiryOf(form, timezone, problems);
  if (problems.length > 0 || from === undefined || to === undefined) {
    return { ok: false, fieldErrors: problems };
  }
  return worded(
    VenueRainCheckClosureSchema.safeParse({
      from,
      to,
      reason: text(form, RAIN_CHECK_CONTROL.reason),
      restrictions: restrictionsOf(form),
      expiresAt,
    }),
  );
}

/** Spending some of one check on a booking. */
export function parseRainCheckRedeemForm(
  form: FormData,
  bookingId: string,
  unit: VenueRainCheckUnit,
  currency: string | null,
): RainCheckRead<VenueRainCheckRedeem> {
  const amount = rainCheckAmountOf(text(form, RAIN_CHECK_CONTROL.amount), unit, currency);
  if (amount === null) {
    return {
      ok: false,
      fieldErrors: [
        { path: RAIN_CHECK_CONTROL.amount, code: 'invalid', message: AMOUNT_HELP[unit] },
      ],
    };
  }
  return worded(VenueRainCheckRedeemSchema.safeParse({ bookingId, amount }));
}

/** The box a schema path belongs to. */
function controlOf(path: string): string {
  const [head] = path.split('.');
  if (head === 'from' || head === 'to') return RAIN_CHECK_CONTROL.closureDate;
  if (head === 'expiresAt') return RAIN_CHECK_CONTROL.expires;
  if (head === 'kind' || head === 'reason' || head === 'unit' || head === 'restrictions') {
    return head;
  }
  return RAIN_CHECK_CONTROL.amount;
}
