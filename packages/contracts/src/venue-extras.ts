/**
 * Priced extras with stock — TASK-243d (`RST-6`, `RST-7`; PRD §12 q1350,
 * ADR-181 §5).
 *
 * An offer (`business_venue_types`) sells extras beside its courts, lanes or
 * tee times: bowling shoes, golf carts, rental clubs, push carts, bumpers. Each
 * extra states how it is charged and how many exist:
 *
 * - `per_item` — the organizer asks for items (two carts, one rental set) and
 *   each item is one of the stock;
 * - `per_person` — the organizer asks for people (three riders) and the stock
 *   used is ⌈people ÷ `personsPerItem`⌉ (two riders share one cart).
 *
 * Stock is **occupied over the booking's slot**: a cart taken for 08:00–12:00
 * is not free at 08:10. Whether one more fits is the peak concurrent use over
 * the asked span (two overlapping bookings that never meet do not add up), the
 * rule a reservation's covers already follow. `stock: null` is not counted
 * (bumpers on every lane). Handedness is two extras, each with its own stock.
 *
 * What was asked is copied onto the booking (name, price, quantity, items), so
 * a later edit of the extra moves neither the payment nor the count.
 */

import { z } from 'zod';

import { IdSchema } from './primitives.js';

export const VENUE_EXTRA_CHARGES = ['per_item', 'per_person'] as const;
export const VenueExtraChargeSchema = z.enum(VENUE_EXTRA_CHARGES);
export type VenueExtraCharge = z.infer<typeof VenueExtraChargeSchema>;

export const VENUE_EXTRAS_MAX = 20;
export const VENUE_EXTRA_STOCK_MAX = 999;
export const VENUE_EXTRA_QUANTITY_MAX = 99;
export const VENUE_EXTRA_PERSONS_MAX = 8;
/** A price ceiling that only catches a typo (a whole price typed in minor units twice). */
export const VENUE_EXTRA_PRICE_MAX = 100_000_000;

/** One extra as the owner states it. */
export const VenueExtraWriteSchema = z
  .object({
    /** Present when editing an extra that exists; absent for a new one. */
    id: IdSchema.optional(),
    name: z.string().trim().min(1).max(60),
    charge: VenueExtraChargeSchema,
    priceMinor: z.int().min(0).max(VENUE_EXTRA_PRICE_MAX),
    /** `per_person` only: how many people one item serves (a cart seats two). */
    personsPerItem: z.int().min(1).max(VENUE_EXTRA_PERSONS_MAX).nullable(),
    /** How many exist; `null` is not counted. */
    stock: z.int().min(0).max(VENUE_EXTRA_STOCK_MAX).nullable(),
    active: z.boolean(),
  })
  .strict()
  .refine((extra) => (extra.charge === 'per_person') === (extra.personsPerItem !== null), {
    path: ['personsPerItem'],
    message: 'Say how many people one item serves when it is charged per person, and only then.',
  });
export type VenueExtraWrite = z.infer<typeof VenueExtraWriteSchema>;

/** `PUT /businesses/:id/venue-extras/:venueTypeId`: the offer's whole list, in order. */
export const VenueExtrasWriteSchema = z
  .object({
    extras: z
      .array(VenueExtraWriteSchema)
      .max(VENUE_EXTRAS_MAX)
      .refine(
        (extras) => {
          const ids = extras.flatMap((extra) => (extra.id === undefined ? [] : [extra.id]));
          return new Set(ids).size === ids.length;
        },
        { message: 'An extra is listed twice.' },
      ),
  })
  .strict();
export type VenueExtrasWrite = z.infer<typeof VenueExtrasWriteSchema>;

export const VenueExtraSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    charge: VenueExtraChargeSchema,
    priceMinor: z.int().min(0),
    personsPerItem: z.int().min(1).nullable(),
    stock: z.int().min(0).nullable(),
    active: z.boolean(),
  })
  .strict();
export type VenueExtra = z.infer<typeof VenueExtraSchema>;

/** `GET /businesses/:id/venue-extras/:venueTypeId`: the dashboard's read. */
export const VenueExtrasViewSchema = z
  .object({
    venueTypeId: IdSchema,
    /** The venue's pricing currency; `null` until it states one. */
    currency: z.string().length(3).nullable(),
    extras: z.array(VenueExtraSchema),
  })
  .strict();
export type VenueExtrasView = z.infer<typeof VenueExtrasViewSchema>;

/** One extra an organizer asks for on a hold: items, or people for a `per_person` extra. */
export const VenueExtraAskSchema = z
  .object({
    extraId: IdSchema,
    quantity: z.int().min(1).max(VENUE_EXTRA_QUANTITY_MAX),
  })
  .strict();
export type VenueExtraAsk = z.infer<typeof VenueExtraAskSchema>;

export const VenueExtraAsksSchema = z
  .array(VenueExtraAskSchema)
  .max(VENUE_EXTRAS_MAX)
  .refine((asks) => new Set(asks.map((ask) => ask.extraId)).size === asks.length, {
    message: 'An extra is asked for twice.',
  });

/** How many of the stock `quantity` takes. */
export function venueExtraItems(
  extra: { readonly charge: VenueExtraCharge; readonly personsPerItem: number | null },
  quantity: number,
): number {
  if (extra.charge === 'per_item') return quantity;
  return Math.ceil(quantity / Math.max(1, extra.personsPerItem ?? 1));
}

/** What `quantity` costs: the price per item or per person, times the quantity. */
export function venueExtraAmount(extra: { readonly priceMinor: number }, quantity: number): number {
  return extra.priceMinor * quantity;
}

export interface VenueExtraUse {
  readonly start: Date;
  readonly end: Date;
  readonly items: number;
}

/**
 * The most items in use at any instant of `[window.start, window.end)`. Spans
 * are half-open: one ending at 12:00 and one starting at 12:00 never meet.
 */
export function venueExtraPeakUse(
  uses: readonly VenueExtraUse[],
  window: { readonly start: Date; readonly end: Date },
): number {
  const from = window.start.getTime();
  const to = window.end.getTime();
  const edges: [number, number][] = [];
  for (const use of uses) {
    const start = Math.max(use.start.getTime(), from);
    const end = Math.min(use.end.getTime(), to);
    if (start >= end || use.items <= 0) continue;
    edges.push([start, use.items], [end, -use.items]);
  }
  // Ends before starts at one instant: half-open spans that touch do not overlap.
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let peak = 0;
  for (const [, delta] of edges) {
    current += delta;
    peak = Math.max(peak, current);
  }
  return peak;
}

/** How many more items are free over the window (`null`: not counted). */
export function venueExtraFree(
  stock: number | null,
  uses: readonly VenueExtraUse[],
  window: { readonly start: Date; readonly end: Date },
): number | null {
  if (stock === null) return null;
  return Math.max(0, stock - venueExtraPeakUse(uses, window));
}

/** An extra offered on the hold form, with what is free for the event's slot. */
export const VenueExtraOfferSchema = z
  .object({
    id: IdSchema,
    name: z.string(),
    charge: VenueExtraChargeSchema,
    priceMinor: z.int().min(0),
    personsPerItem: z.int().min(1).nullable(),
    /** Items free over the slot; `null` when the stock is not counted. */
    free: z.int().min(0).nullable(),
  })
  .strict();
export type VenueExtraOffer = z.infer<typeof VenueExtraOfferSchema>;

export const VenueExtraHoldOptionsSchema = z
  .object({
    currency: z.string().length(3).nullable(),
    offered: z.array(VenueExtraOfferSchema),
    /** What the event's live hold took. */
    held: z.array(VenueExtraAskSchema),
  })
  .strict();
export type VenueExtraHoldOptions = z.infer<typeof VenueExtraHoldOptionsSchema>;

/** One line of a facility payment beside its courts or places. */
export const VenuePaymentLineSchema = z
  .object({
    name: z.string(),
    charge: VenueExtraChargeSchema,
    quantity: z.int().min(1),
    unitPriceMinor: z.int().min(0),
    amountMinor: z.int().min(0),
  })
  .strict();
export type VenuePaymentLine = z.infer<typeof VenuePaymentLineSchema>;
