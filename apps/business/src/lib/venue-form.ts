/**
 * The venue block's form, and the availability calendar behind it (`BIZ-4`).
 *
 * ## Availability is the *same shape* as opening hours, deliberately
 *
 * A venue that takes bookings on Friday evenings is saying the same kind of
 * thing as a shop that opens on Friday evenings, and `VenueAvailabilitySchema`
 * reuses `WeeklyHoursSchema` for exactly that reason. Two shapes would mean two
 * editors and two engines. So the calendar editor here reuses `hours-form.ts`'s
 * parser, and "blackout dates" is what an hours schedule calls a closure.
 *
 * ## Pricing is minor units with an explicit currency
 *
 * A venue's currency is its own rather than the organizer's — somebody booking
 * a room in Madrid pays in euros whatever their account is set to — so it is a
 * field rather than an inference. `flat` and `perPerson` may both be present:
 * a room hire plus a head charge is how venues actually price, and forcing one
 * would put the other in `notes` where nothing can read it.
 */

import {
  currencyExponent,
  parsePrintedPrice,
  venueDetailsFromForm,
  venueDetailsProblems,
  vetVenueBookingUrl,
  type FieldError,
  type VenueDetailValue,
  type VenueType,
} from '@jeiger/contracts';
import { z } from 'zod';

import { parseWeeklyHours, type WeeklyHoursForm } from '@/lib/hours-form';
import { toMinorUnits } from '@/lib/product-form';

/** What `PUT /businesses/:id/venue` accepts. */
export const VenueFormSchema = z
  .object({
    venueCapable: z.boolean(),
    venueCapacity: z.union([z.int().positive(), z.null()]).optional(),
    venuePricing: z
      .object({
        currency: z.string().regex(/^[A-Z]{3}$/u),
        flat: z.union([z.int().nonnegative(), z.null()]).optional(),
        perPerson: z.union([z.int().nonnegative(), z.null()]).optional(),
        minimumSpend: z.union([z.int().nonnegative(), z.null()]).optional(),
        depositPct: z.union([z.int().min(0).max(100), z.null()]).optional(),
        notes: z.string().trim().min(1).max(1_000).nullish(),
      })
      .nullish(),
    venueAvailability: z
      .object({
        /*
         * `partialRecord`, not `record`.
         *
         * In zod 4 a `record` with an enum key is **exhaustive**: it demands
         * every weekday be present, so a venue that takes bookings on Friday
         * evenings and nothing else was refused with six "required" errors on
         * days it had deliberately left empty. `WeeklyHoursSchema` in
         * `@jeiger/contracts` uses `partialRecord` for exactly this reason, and
         * this mirrors it. The browser spec found it.
         */
        weekly: z.partialRecord(
          z.enum(['0', '1', '2', '3', '4', '5', '6']),
          z.array(z.object({ opens: z.string(), closes: z.string() })),
        ),
        blackoutDates: z.array(z.string().regex(/^\d{4}-\d{2}-\d{2}$/u)).max(400),
        maxAdvanceDays: z.union([z.int().min(1).max(1_095), z.null()]).optional(),
        minNoticeHours: z.union([z.int().min(0).max(8_760), z.null()]).optional(),
      })
      .nullish(),
  })
  .strict()
  .refine((value) => !value.venueCapable || (value.venueCapacity ?? 0) > 0, {
    message: 'A venue has to say how many people fit.',
    path: ['venueCapacity'],
  });
export type VenueForm = z.infer<typeof VenueFormSchema>;

export function parseVenueForm(form: FormData): Record<string, unknown> {
  const venueCapable = form.get('venueCapable') === 'on' || form.get('venueCapable') === 'true';

  /*
   * Turning it off sends the flag and nothing else. The API clears capacity,
   * pricing and availability itself; sending last month's prices alongside an
   * "off" would be how they come back next time somebody ticks the box.
   */
  if (!venueCapable) return { venueCapable: false };

  const capacity = Number(String(form.get('venueCapacity') ?? '').trim());
  const weekly = parseWeeklyHours(form);

  return {
    venueCapable: true,
    venueCapacity: Number.isFinite(capacity) && capacity > 0 ? Math.trunc(capacity) : null,
    venuePricing: pricingFrom(form),
    venueAvailability: {
      // A failed parse yields an empty week rather than an error: the hours
      // grid's own save is where a malformed time is reported, and a venue
      // block that refused to save because of one is a worse trade than one
      // that saves the prices and leaves the calendar empty.
      weekly: weekly.ok ? (weekly.hours as WeeklyHoursForm) : {},
      blackoutDates: splitDates(String(form.get('blackoutDates') ?? '')),
      maxAdvanceDays: intOrNull(String(form.get('maxAdvanceDays') ?? '')),
      minNoticeHours: intOrNull(String(form.get('minNoticeHours') ?? '')),
    },
  };
}

function pricingFrom(form: FormData): Record<string, unknown> | null {
  const currency = String(form.get('venueCurrency') ?? '')
    .trim()
    .toUpperCase();
  // No currency, no price list: an amount with no currency is a number nobody
  // can charge.
  if (currency.length !== 3) return null;

  return {
    currency,
    flat: toMinorUnits(String(form.get('venueFlat') ?? '')),
    perPerson: toMinorUnits(String(form.get('venuePerPerson') ?? '')),
    minimumSpend: toMinorUnits(String(form.get('venueMinimumSpend') ?? '')),
    depositPct: intOrNull(String(form.get('venueDepositPct') ?? '')),
    notes: emptyToNull(String(form.get('venueNotes') ?? '')),
  };
}

/** One date per line, `YYYY-MM-DD`. Anything else is dropped rather than sent. */
export function splitDates(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[\n,]/u)
        .map((entry) => entry.trim())
        .filter((entry) => /^\d{4}-\d{2}-\d{2}$/u.test(entry)),
    ),
  ];
}

function intOrNull(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  const parsed = Number(trimmed);
  return Number.isInteger(parsed) ? parsed : null;
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/* ------------------------------------------------------------ venue types */

/*
 * What a venue offers (TASK-240, BIZ-8): the venue types it is, how many of
 * each it has, and its answers to each type's facility questions.
 *
 * ## The controls are named by type, never by position
 *
 * `PUT /businesses/:id/venue-types` takes an array and answers its refusals by
 * index (`items.1.details.surface`). The form is not an array — it is a list of
 * checkable cards, any of which may be unticked — so every control carries its
 * type's id (`type.<id>.units`, `type.<id>.detail.surface`) and the index is
 * turned back into that id by `venueOfferControlOf`, using the order the body
 * was built in. An error bound by position would land on whichever card
 * happened to be second.
 *
 * ## The field list is the server's, re-read at save time
 *
 * The parser takes the `available` types the action has just read from the
 * API, not ones the browser posted: a field the console added a minute ago is
 * asked for, and a type the browser invented is not sent.
 */

/** The checkbox every type card carries; its value is the type's id. */
export const VENUE_TYPE_FIELD = 'venueType';

/** `type.<id>`, `type.<id>.units`, `type.<id>.instant`, `type.<id>.notice`, `type.<id>.detail.<key>`. */
export function venueTypeControl(
  typeId: string,
  rest?:
    | 'units'
    | 'instant'
    | 'notice'
    | 'price'
    | 'cutoff'
    | 'turnaround'
    | 'perUnit'
    | 'adjacency'
    | 'external'
    | 'integrationDown'
    | 'policy'
    | `detail.${string}`,
): string {
  return rest === undefined ? `type.${typeId}` : `type.${typeId}.${rest}`;
}

export interface VenueOffersForm {
  /** The body for `PUT …/venue-types`, before `VenueOffersWriteSchema` checks it. */
  readonly body: {
    readonly items: {
      readonly venueTypeId: string;
      readonly units: unknown;
      readonly details: Record<string, VenueDetailValue>;
      readonly instantBook?: boolean;
      readonly minNoticeHours?: unknown;
      readonly unitPriceMinor?: unknown;
      readonly cancelCutoffHours?: unknown;
      readonly cancellationPolicy?: unknown;
      readonly turnaroundMinutes?: unknown;
      readonly maxPerUnit?: unknown;
      readonly adjacency?: unknown;
      readonly externalBookingUrl?: unknown;
      readonly integrationUnavailable?: boolean;
    }[];
  };
  /** `body.items[i].venueTypeId`, for turning an index back into a card. */
  readonly order: readonly string[];
  /** Facility answers `venueDetailsProblems` refused, already named by control. */
  readonly problems: readonly FieldError[];
}

/**
 * The ticked cards, in the order `available` lists them, as the write's body.
 *
 * A units box that is not a whole number is passed through as typed, so the
 * schema names it beside its box rather than this guessing a number.
 */
export function parseVenueOffersForm(
  form: FormData,
  available: readonly VenueType[],
  /** TASK-241d: the venue's pricing currency, re-read from the API; null: none set. */
  currency: string | null = null,
): VenueOffersForm {
  const ticked = new Set(form.getAll(VENUE_TYPE_FIELD).map(String));
  const read = (name: string): string[] => form.getAll(name).map(String);

  const items: VenueOffersForm['body']['items'][number][] = [];
  const problems: FieldError[] = [];

  for (const type of available) {
    if (!ticked.has(type.id)) continue;
    const rawUnits = String(form.get(venueTypeControl(type.id, 'units')) ?? '').trim();
    const details = venueDetailsFromForm(
      type.facilityFields,
      read,
      `${venueTypeControl(type.id)}.detail.`,
    );
    // TASK-241d: the court price, read in the venue's own currency by the parser
    // printed prices use, and the cut-off; drawn only while payments are open.
    const priceDrawn = form.has(venueTypeControl(type.id, 'price'));
    const rawPrice = String(form.get(venueTypeControl(type.id, 'price')) ?? '').trim();
    const rawCutoff = String(form.get(venueTypeControl(type.id, 'cutoff')) ?? '').trim();
    let unitPriceMinor: unknown = null;
    if (priceDrawn && rawPrice !== '') {
      const parsed = currency === null ? null : parsePrintedPrice(rawPrice, currency);
      if (parsed === null) {
        problems.push({
          path: venueTypeControl(type.id, 'price'),
          code: currency === null ? 'no_currency' : 'invalid',
          message:
            currency === null
              ? 'Set the venue’s pricing currency above before pricing a court.'
              : 'Write the price as it would be printed, for example 20.00.',
        });
      }
      unitPriceMinor = parsed;
    }
    // TASK-241c: drawn only while instant booking is open; absent, the offer is
    // saved without it (off, the API's default notice).
    const instantDrawn = form.has(venueTypeControl(type.id, 'notice'));
    const rawNotice = String(form.get(venueTypeControl(type.id, 'notice')) ?? '').trim();
    // TASK-243b: the lane rules, drawn for a type sold as exclusive units only.
    const rulesDrawn = form.has(venueTypeControl(type.id, 'turnaround'));
    const rawTurnaround = String(form.get(venueTypeControl(type.id, 'turnaround')) ?? '').trim();
    const rawPerUnit = String(form.get(venueTypeControl(type.id, 'perUnit')) ?? '').trim();
    const rawAdjacency = String(form.get(venueTypeControl(type.id, 'adjacency')) ?? '').trim();
    // TASK-243g: the venue's own booking page and its outage mark, drawn only behind
    // `venue_external_booking`; a page that is not a vetted https address is named here.
    const externalDrawn = form.has(venueTypeControl(type.id, 'external'));
    const rawExternal = String(form.get(venueTypeControl(type.id, 'external')) ?? '').trim();
    if (externalDrawn && rawExternal !== '' && vetVenueBookingUrl(rawExternal) === null) {
      problems.push({
        path: venueTypeControl(type.id, 'external'),
        code: 'invalid',
        message:
          'Give the venue’s booking page as a full https:// address, for example https://book.example.com.',
      });
    }
    items.push({
      venueTypeId: type.id,
      units: /^\d+$/u.test(rawUnits) ? Number(rawUnits) : rawUnits,
      details,
      ...(instantDrawn
        ? {
            instantBook: form.get(venueTypeControl(type.id, 'instant')) === 'on',
            minNoticeHours: /^\d+$/u.test(rawNotice) ? Number(rawNotice) : rawNotice,
          }
        : {}),
      ...(rulesDrawn
        ? {
            turnaroundMinutes:
              rawTurnaround === ''
                ? 0
                : /^\d+$/u.test(rawTurnaround)
                  ? Number(rawTurnaround)
                  : rawTurnaround,
            maxPerUnit:
              rawPerUnit === ''
                ? null
                : /^\d+$/u.test(rawPerUnit)
                  ? Number(rawPerUnit)
                  : rawPerUnit,
            adjacency: rawAdjacency === '' ? 'none' : rawAdjacency,
          }
        : {}),
      ...(externalDrawn
        ? {
            externalBookingUrl: rawExternal === '' ? null : rawExternal,
            integrationUnavailable: form.get(venueTypeControl(type.id, 'integrationDown')) === 'on',
          }
        : {}),
      ...(priceDrawn
        ? {
            unitPriceMinor,
            cancelCutoffHours:
              rawCutoff === '' ? null : /^\d+$/u.test(rawCutoff) ? Number(rawCutoff) : rawCutoff,
            // TASK-279 (q1497): absent from a form drawn before the select existed.
            ...(form.has(venueTypeControl(type.id, 'policy'))
              ? { cancellationPolicy: String(form.get(venueTypeControl(type.id, 'policy'))) }
              : {}),
          }
        : {}),
    });
    for (const problem of venueDetailsProblems(type.facilityFields, details)) {
      problems.push({
        path: venueTypeControl(type.id, `detail.${problem.path.replace(/^details\./u, '')}`),
        code: problem.code,
        message: problem.message,
      });
    }
  }

  return { body: { items }, order: items.map((item) => item.venueTypeId), problems };
}

/**
 * An API or schema path (`items.1.details.surface`) as the control it belongs
 * to (`type.<id>.detail.surface`). A path that names no item is kept as it is.
 */
export function venueOfferControlOf(path: string, order: readonly string[]): string {
  const match = /^items\.(\d+)(?:\.(.+))?$/u.exec(path);
  if (match === null) return path;
  const typeId = order[Number(match[1])];
  if (typeId === undefined) return path;
  const rest = match[2];
  if (rest === 'units') return venueTypeControl(typeId, 'units');
  if (rest === 'instantBook') return venueTypeControl(typeId, 'instant');
  if (rest === 'minNoticeHours') return venueTypeControl(typeId, 'notice');
  if (rest === 'unitPriceMinor') return venueTypeControl(typeId, 'price');
  if (rest === 'cancelCutoffHours') return venueTypeControl(typeId, 'cutoff');
  if (rest === 'cancellationPolicy') return venueTypeControl(typeId, 'policy');
  if (rest === 'turnaroundMinutes') return venueTypeControl(typeId, 'turnaround');
  if (rest === 'maxPerUnit') return venueTypeControl(typeId, 'perUnit');
  if (rest === 'adjacency') return venueTypeControl(typeId, 'adjacency');
  if (rest === 'externalBookingUrl') return venueTypeControl(typeId, 'external');
  if (rest === 'integrationUnavailable') return venueTypeControl(typeId, 'integrationDown');
  const detail = rest === undefined ? null : /^details\.(.+)$/u.exec(rest);
  if (detail !== null && detail[1] !== undefined) {
    return venueTypeControl(typeId, `detail.${detail[1]}`);
  }
  return venueTypeControl(typeId);
}

/** TASK-241d: a stored court price as the box shows it, in the currency's own decimals. */
export function priceText(minor: number | null | undefined, currency: string | null): string {
  if (minor === null || minor === undefined || currency === null) return '';
  const exponent = currencyExponent(currency);
  return (minor / 10 ** exponent).toFixed(exponent);
}
