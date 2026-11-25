/**
 * Outings and parties: a venue's quote on a request — TASK-243e (`RST-4`,
 * `RST-6`, `RST-7`; PRD §12 q1350, ADR-181 §4).
 *
 * "Request an outing" and "Plan a party" are request-to-book (`RST-4`), not a
 * new booking mode: the organizer's request is one booking for the whole group
 * — a golf party larger than one tee time is refused an instant hold
 * (`outing`) and asked by request, never split into foursomes. The venue
 * answers the request with a **quote**: priced lines (a party room may carry
 * its own interval beside the lanes), an expiry, a deposit and when it is due,
 * when the balance and the final headcount are due, and a cancellation
 * schedule. The organizer accepting the quote accepts the booking, and the
 * facility payment then asks for the deposit (or the whole, when no deposit).
 *
 * A quote is replaced, never edited: a new one withdraws the one before, so
 * what the organizer accepted is exactly what was sent.
 *
 * TASK-243l: a golf quote may be a **shotgun start** — every group tees off at
 * the booking's start, each on its own hole. The quote names the round (9 or 18
 * holes) and the groups per starting hole; accepting it blocks the tee sheet for
 * the round's length.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const VENUE_QUOTE_STATUSES = ['sent', 'accepted', 'declined', 'withdrawn'] as const;
export const VenueQuoteStatusSchema = z.enum(VENUE_QUOTE_STATUSES);
export type VenueQuoteStatus = z.infer<typeof VenueQuoteStatusSchema>;

export const VENUE_QUOTE_LINES_MAX = 30;
export const VENUE_QUOTE_STEPS_MAX = 10;
/** A ceiling that only catches a typo, per line and in total. */
export const VENUE_QUOTE_AMOUNT_MAX = 1_000_000_000;

export const VenueQuoteLineSchema = z
  .object({
    label: z.string().trim().min(1).max(80),
    quantity: z.int().min(1).max(999),
    unitPriceMinor: z.int().min(0).max(VENUE_QUOTE_AMOUNT_MAX),
    /** A line with its own interval (a party room beside the lanes); both or neither. */
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
  })
  .strict()
  .refine((line) => (line.startsAt === null) === (line.endsAt === null), {
    path: ['endsAt'],
    message: 'Give a line both a start and an end, or neither.',
  })
  .refine(
    (line) =>
      line.startsAt === null ||
      line.endsAt === null ||
      Date.parse(line.endsAt) > Date.parse(line.startsAt),
    { path: ['endsAt'], message: 'A line must end after it starts.' },
  );
export type VenueQuoteLine = z.infer<typeof VenueQuoteLineSchema>;

/** Cancelled at least `daysBefore` days before the start: `refundPercent` of what was paid back. */
export const VenueQuoteCancellationStepSchema = z
  .object({
    daysBefore: z.int().min(0).max(365),
    refundPercent: z.int().min(0).max(100),
  })
  .strict();
export type VenueQuoteCancellationStep = z.infer<typeof VenueQuoteCancellationStepSchema>;

/** TASK-243l: the holes a shotgun group may start on, and the groups one hole takes. */
export const VENUE_SHOTGUN_HOLE_MAX = 18;
export const VENUE_SHOTGUN_GROUPS_MAX = 3;

export const VenueQuoteShotgunStartSchema = z
  .object({
    hole: z.int().min(1).max(VENUE_SHOTGUN_HOLE_MAX),
    groups: z.int().min(1).max(VENUE_SHOTGUN_GROUPS_MAX),
  })
  .strict();
export type VenueQuoteShotgunStart = z.infer<typeof VenueQuoteShotgunStartSchema>;

/** TASK-243l: a shotgun start — the round, and the groups on each starting hole. */
export const VenueQuoteShotgunSchema = z
  .object({
    holes: z.union([z.literal(9), z.literal(18)]),
    starts: z.array(VenueQuoteShotgunStartSchema).min(1).max(VENUE_SHOTGUN_HOLE_MAX),
  })
  .strict()
  .refine(
    (shotgun) => new Set(shotgun.starts.map((start) => start.hole)).size === shotgun.starts.length,
    {
      path: ['starts'],
      message: 'Name each starting hole once.',
    },
  );
export type VenueQuoteShotgun = z.infer<typeof VenueQuoteShotgunSchema>;

/** TASK-243l: the groups a shotgun start sends out. */
export function venueShotgunGroups(shotgun: Pick<VenueQuoteShotgun, 'starts'>): number {
  return shotgun.starts.reduce((sum, start) => sum + start.groups, 0);
}

/** What a line costs. */
export function venueQuoteLineAmount(line: {
  readonly quantity: number;
  readonly unitPriceMinor: number;
}): number {
  return line.quantity * line.unitPriceMinor;
}

/** What a quote's lines add up to. */
export function venueQuoteTotal(
  lines: readonly { readonly quantity: number; readonly unitPriceMinor: number }[],
): number {
  return lines.reduce((sum, line) => sum + venueQuoteLineAmount(line), 0);
}

/** `POST /businesses/:id/venue-bookings/:bookingId/quote`: the venue's quote. */
export const VenueQuoteWriteSchema = z
  .object({
    lines: z.array(VenueQuoteLineSchema).min(1).max(VENUE_QUOTE_LINES_MAX),
    /** 0: the whole is due on acceptance. */
    depositMinor: z.int().min(0).max(VENUE_QUOTE_AMOUNT_MAX),
    depositDueAt: IsoDateTimeSchema.nullable(),
    balanceDueAt: IsoDateTimeSchema.nullable(),
    finalHeadcountAt: IsoDateTimeSchema.nullable(),
    cancellation: z
      .array(VenueQuoteCancellationStepSchema)
      .max(VENUE_QUOTE_STEPS_MAX)
      .refine((steps) => new Set(steps.map((step) => step.daysBefore)).size === steps.length, {
        message: 'Each step needs its own number of days.',
      }),
    /** The organizer may accept until this instant. */
    expiresAt: IsoDateTimeSchema,
    note: z.string().trim().max(500).nullable(),
    /** TASK-243l: a golf outing's shotgun start; absent or null for any other quote. */
    shotgun: VenueQuoteShotgunSchema.nullable().optional(),
  })
  .strict()
  .refine((quote) => venueQuoteTotal(quote.lines) <= VENUE_QUOTE_AMOUNT_MAX, {
    path: ['lines'],
    message: 'The quote is larger than the platform takes.',
  })
  .refine((quote) => quote.depositMinor <= venueQuoteTotal(quote.lines), {
    path: ['depositMinor'],
    message: 'The deposit cannot be more than the quote.',
  });
export type VenueQuoteWrite = z.infer<typeof VenueQuoteWriteSchema>;

/** A quote as either side reads it. */
export const VenueQuoteSchema = z
  .object({
    id: IdSchema,
    bookingId: IdSchema,
    status: VenueQuoteStatusSchema,
    /** True once a `sent` quote is past `expiresAt`: it can no longer be accepted. */
    expired: z.boolean(),
    currency: z.string().length(3),
    totalMinor: z.int().min(0),
    lines: z.array(VenueQuoteLineSchema),
    depositMinor: z.int().min(0),
    depositDueAt: IsoDateTimeSchema.nullable(),
    balanceDueAt: IsoDateTimeSchema.nullable(),
    finalHeadcountAt: IsoDateTimeSchema.nullable(),
    cancellation: z.array(VenueQuoteCancellationStepSchema),
    expiresAt: IsoDateTimeSchema,
    note: z.string().nullable(),
    /** TASK-243l: the shotgun start the quote names, if any. */
    shotgun: VenueQuoteShotgunSchema.nullable().optional(),
    sentAt: IsoDateTimeSchema,
    decidedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type VenueQuote = z.infer<typeof VenueQuoteSchema>;

/** What the facility payment asks when a quote is accepted: the deposit, or the whole. */
export function venueQuoteDue(quote: {
  readonly depositMinor: number;
  readonly totalMinor: number;
}): number {
  return quote.depositMinor > 0 ? quote.depositMinor : quote.totalMinor;
}

/**
 * How much of what was paid comes back when the organizer cancels at `now`:
 * the step with the most days that is still at least that far from the start.
 * No step that far: nothing. No schedule at all: everything (no terms were set).
 */
export function venueQuoteRefundPercent(
  cancellation: readonly VenueQuoteCancellationStep[],
  startsAt: Date,
  now: Date,
): number {
  if (cancellation.length === 0) return 100;
  const daysLeft = (startsAt.getTime() - now.getTime()) / 86_400_000;
  let best: VenueQuoteCancellationStep | undefined;
  for (const step of cancellation) {
    if (daysLeft < step.daysBefore) continue;
    if (best === undefined || step.daysBefore > best.daysBefore) best = step;
  }
  return best?.refundPercent ?? 0;
}

/** A refund of `percent` of `paidMinor`, rounded down to a whole minor unit. */
export function venueQuoteRefundAmount(paidMinor: number, percent: number): number {
  return Math.floor((paidMinor * percent) / 100);
}
