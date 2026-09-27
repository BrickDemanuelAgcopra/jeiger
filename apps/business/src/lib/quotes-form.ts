/**
 * The Quotes console's `FormData`, read into the contracts write bodies
 * (P93b · `SVC-1`).
 *
 * ## Parsed with the API's own schema
 *
 * `ServiceQuoteWriteSchema` and `ServiceSettingsWriteSchema` are what
 * `LeadService.quote` and `ServiceSettingsService.put` parse with, so a refusal
 * found here carries the **same field paths** the API's `details.issues` would
 * (`amountMinor`, `appointments.bookingUrl`) and the form binds either to the
 * same control. The cross-field rules — a range has a maximum and only a range
 * does, an on-site quote carries no amount, booking elsewhere needs its link —
 * are the schema's refinements, not a second copy.
 *
 * ## Money
 *
 * Typed in major units and converted by **the currency's own exponent**, read
 * from `Intl` the way `@jeiger/ui`'s `formatMoney` reads it — so a quote in yen
 * is not a hundred times the price somebody typed. An amount that cannot be
 * read is `NaN`, which the schema refuses with its own sentence, rather than
 * `null`, which it would read as "no amount" and accept for an on-site quote.
 *
 * ## The appointment windows are the Hours grid
 *
 * `parseWeeklyHours` with the {@link WINDOW_PREFIX}, the P81b shifts
 * arrangement: one parser for every weekly grid, so the overnight and `24:00`
 * rules are the hours engine's and not a second implementation's.
 */

import {
  ServiceQuoteWriteSchema,
  ServiceSettingsWriteSchema,
  type ServiceQuoteWrite,
  type ServiceSettingsWrite,
} from '@jeiger/contracts';

import { fromZod, type ActionFailure } from '@/actions/action-result';
import { parseWeeklyHours } from '@/lib/hours-form';

export const QUOTE_FIELDS = {
  priceType: 'priceType',
  amount: 'amount',
  maxAmount: 'maxAmount',
  currency: 'currency',
  earliestStart: 'earliestStart',
  availabilityNote: 'availabilityNote',
  message: 'message',
} as const;

export const SETTINGS_FIELDS = {
  acceptingLeads: 'acceptingLeads',
  nearbyJobs: 'nearbyJobs',
  mode: 'appointmentMode',
  bookingUrl: 'bookingUrl',
  slotMinutes: 'slotMinutes',
} as const;

/** Distinguishes the appointment grid's inputs: `appt-day-1-opens-0`. */
export const WINDOW_PREFIX = 'appt-';

/**
 * The API's field path → the control that shows its message. A refusal about
 * `amountMinor` is drawn under the **Amount** box, typed in major units.
 */
const FIELD_OF_PATH: Readonly<Record<string, string>> = {
  amountMinor: QUOTE_FIELDS.amount,
  maxAmountMinor: QUOTE_FIELDS.maxAmount,
  'appointments.mode': SETTINGS_FIELDS.mode,
  'appointments.bookingUrl': SETTINGS_FIELDS.bookingUrl,
  'appointments.slotMinutes': SETTINGS_FIELDS.slotMinutes,
};

/** The control a field error belongs to — its own name when it has no mapping. */
export function controlOf(path: string): string {
  if (FIELD_OF_PATH[path] !== undefined) return FIELD_OF_PATH[path];
  // `appointments.windows.1.0.opens` is the grid, as a whole.
  if (path.startsWith('appointments.windows')) return 'windows';
  return path;
}

export type Parsed<T> =
  { readonly ok: true; readonly data: T } | { readonly ok: false; readonly failure: ActionFailure };

function text(form: FormData, name: string): string {
  return String(form.get(name) ?? '').trim();
}

function orNull(value: string): string | null {
  return value.length === 0 ? null : value;
}

/** How many minor units one major unit of `currency` is, per `Intl` — 100 for GBP, 1 for JPY. */
export function minorScale(currency: string): number {
  try {
    const digits =
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2;
    return 10 ** digits;
  } catch {
    // An unknown code: the schema refuses the currency itself, so the scale does not matter.
    return 100;
  }
}

/**
 * `"1,250.50"` in GBP → `125050`. Empty is `null`; anything unreadable is `NaN`,
 * so the schema's own message names the field rather than the amount vanishing.
 */
export function toMinor(value: string, currency: string): number | null {
  const trimmed = value.replace(/,/gu, '').trim();
  if (trimmed.length === 0) return null;
  if (!/^\d+(?:\.\d+)?$/u.test(trimmed)) return Number.NaN;
  return Math.round(Number(trimmed) * minorScale(currency));
}

/** A stored minor amount back into the box, in the currency's own decimals. */
export function fromMinor(value: number | null, currency: string | null): string {
  if (value === null) return '';
  const scale = minorScale(currency ?? 'GBP');
  const digits = Math.round(Math.log10(scale));
  return (value / scale).toFixed(digits);
}

export function parseQuoteForm(form: FormData): Parsed<ServiceQuoteWrite> {
  const priceType = text(form, QUOTE_FIELDS.priceType);
  const currency = text(form, QUOTE_FIELDS.currency).toUpperCase();
  const priced = priceType !== 'on_site';

  const candidate = {
    priceType,
    amountMinor: priced ? toMinor(text(form, QUOTE_FIELDS.amount), currency) : null,
    maxAmountMinor:
      priceType === 'range' ? toMinor(text(form, QUOTE_FIELDS.maxAmount), currency) : null,
    currency: priced ? orNull(currency) : null,
    earliestStart: orNull(text(form, QUOTE_FIELDS.earliestStart)),
    availabilityNote: orNull(text(form, QUOTE_FIELDS.availabilityNote)),
    message: text(form, QUOTE_FIELDS.message),
  };

  const parsed = ServiceQuoteWriteSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, failure: fromZod(parsed.error, 'Check the quote.') };
  return { ok: true, data: parsed.data };
}

export function parseSettingsForm(form: FormData): Parsed<ServiceSettingsWrite> {
  const mode = text(form, SETTINGS_FIELDS.mode);
  const windows = parseWeeklyHours(form, WINDOW_PREFIX);
  if (!windows.ok) return { ok: false, failure: windows.failure };

  const slot = text(form, SETTINGS_FIELDS.slotMinutes);
  const candidate = {
    acceptingLeads: form.get(SETTINGS_FIELDS.acceptingLeads) === 'on',
    nearbyJobs: form.get(SETTINGS_FIELDS.nearbyJobs) === 'on',
    appointments: {
      mode,
      // Only the mode that uses a value sends it: the service stores null for the others.
      bookingUrl: mode === 'booking_url' ? orNull(text(form, SETTINGS_FIELDS.bookingUrl)) : null,
      slotMinutes: mode === 'jeiger' ? (slot.length === 0 ? null : Number(slot)) : null,
      // Always sent: the service keeps the grid whatever the mode, so switching to
      // "book elsewhere" for a month does not throw away the week somebody drew.
      windows: windows.hours,
    },
  };

  const parsed = ServiceSettingsWriteSchema.safeParse(candidate);
  if (!parsed.success) return { ok: false, failure: fromZod(parsed.error, 'Check the settings.') };
  return { ok: true, data: parsed.data };
}
