/**
 * A venue's promo codes and a booking's reference — TASK-287 and TASK-288
 * (`BIZ-11`, `EVT-26`; PRD §12 q1498 (9)).
 *
 * The Halo Hub's checkout asks "Have a promo code?" and OpenCourt's partners
 * make vouchers for money off a court (both read 2026-12-12). A venue makes a
 * code worth a percentage or an amount off **the courts** (never the extras),
 * optionally for one offer, a window and a number of uses; an organizer types
 * it when holding courts, and the discount is copied onto the booking under
 * the venue lock — so it is what the payment charges whatever the venue edits
 * later. A use counts while its booking stands, so a lapsed or cancelled hold
 * gives the use back with nothing to undo.
 *
 * Both sites also give every booking a code to quote at the desk. JEIGER's
 * organizer always has an account, so the reference is a short, readable
 * form of the booking's id that the organizer and the venue both see and the
 * venue can look a booking up by — never a credential.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const VENUE_PROMO_KINDS = ['percent', 'amount'] as const;
export const VenuePromoKindSchema = z.enum(VENUE_PROMO_KINDS);
export type VenuePromoKind = z.infer<typeof VenuePromoKindSchema>;

/** The most codes one venue keeps (active or not). */
export const VENUE_PROMOS_MAX = 100;
/** 100% off, in basis points. */
export const VENUE_PROMO_PERCENT_MAX_BP = 10_000;

/** A code as typed: letters, digits and dashes, compared without case. */
export const VenuePromoCodeSchema = z
  .string()
  .trim()
  .min(3)
  .max(24)
  .regex(/^[A-Za-z0-9-]+$/u, 'Letters, digits and dashes only.');

/** The one spelling a code is stored and compared in. */
export function venuePromoCodeKey(code: string): string {
  return code.trim().toUpperCase();
}

/** `POST /businesses/:businessId/venue-promos`. */
export const VenuePromoWriteSchema = z
  .object({
    code: VenuePromoCodeSchema,
    kind: VenuePromoKindSchema,
    percentBp: z.int().min(1).max(VENUE_PROMO_PERCENT_MAX_BP).nullable(),
    amountMinor: z.int().min(1).max(100_000_000).nullable(),
    /** One offer only, or every offer when `null`. */
    venueTypeId: IdSchema.nullable(),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    maxUses: z.int().min(1).max(100_000).nullable(),
  })
  .strict()
  .superRefine((body, ctx) => {
    if (body.kind === 'percent' && body.percentBp === null) {
      ctx.addIssue({ code: 'custom', path: ['percentBp'], message: 'Say how much off.' });
    }
    if (body.kind === 'amount' && body.amountMinor === null) {
      ctx.addIssue({ code: 'custom', path: ['amountMinor'], message: 'Say how much off.' });
    }
    if (
      body.startsAt !== null &&
      body.endsAt !== null &&
      Date.parse(body.endsAt) <= Date.parse(body.startsAt)
    ) {
      ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'End after the start.' });
    }
  });
export type VenuePromoWrite = z.infer<typeof VenuePromoWriteSchema>;

/** `PUT /businesses/:businessId/venue-promos/:promoId/status`: stop or restart a code. */
export const VenuePromoStatusWriteSchema = z.object({ active: z.boolean() }).strict();
export type VenuePromoStatusWrite = z.infer<typeof VenuePromoStatusWriteSchema>;

export const VenuePromoSchema = z
  .object({
    id: IdSchema,
    code: z.string(),
    kind: VenuePromoKindSchema,
    percentBp: z.int().nullable(),
    amountMinor: z.int().nullable(),
    venueTypeId: IdSchema.nullable(),
    startsAt: IsoDateTimeSchema.nullable(),
    endsAt: IsoDateTimeSchema.nullable(),
    maxUses: z.int().nullable(),
    /** Bookings standing on it now (held, requested or accepted). */
    used: z.int().min(0),
    active: z.boolean(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type VenuePromo = z.infer<typeof VenuePromoSchema>;

/** `GET /businesses/:businessId/venue-promos`. */
export const VenuePromoListSchema = z
  .object({
    promos: z.array(VenuePromoSchema),
    /** The venue's pricing currency, which an amount off is in; `null` until it states one. */
    currency: z.string().length(3).nullable(),
  })
  .strict();
export type VenuePromoList = z.infer<typeof VenuePromoListSchema>;

/** Why a code typed at a hold does not apply, in the order they are asked. */
export const VENUE_PROMO_REFUSALS = [
  'unknown',
  'inactive',
  'not_started',
  'ended',
  'other_offer',
  'used_up',
] as const;
export type VenuePromoRefusal = (typeof VENUE_PROMO_REFUSALS)[number];

/** May this code be used now, for this offer, with `used` bookings already on it? */
export function venuePromoRefusal(
  promo: {
    readonly active: boolean;
    readonly startsAt: Date | null;
    readonly endsAt: Date | null;
    readonly venueTypeId: string | null;
    readonly maxUses: number | null;
  },
  input: { readonly now: Date; readonly venueTypeId: string; readonly used: number },
): VenuePromoRefusal | null {
  if (!promo.active) return 'inactive';
  if (promo.startsAt !== null && input.now.getTime() < promo.startsAt.getTime()) {
    return 'not_started';
  }
  if (promo.endsAt !== null && input.now.getTime() >= promo.endsAt.getTime()) return 'ended';
  if (promo.venueTypeId !== null && promo.venueTypeId !== input.venueTypeId) return 'other_offer';
  if (promo.maxUses !== null && input.used >= promo.maxUses) return 'used_up';
  return null;
}

/**
 * The money off `amountMinor` of court time: a percentage rounded down to a
 * whole minor unit, or the amount — never more than the courts cost.
 * Integer arithmetic throughout.
 */
export function venuePromoDiscount(
  amountMinor: number,
  promo: {
    readonly kind: VenuePromoKind;
    readonly percentBp: number | null;
    readonly amountMinor: number | null;
  },
): number {
  const base = Math.max(0, Math.trunc(amountMinor));
  const off =
    promo.kind === 'percent'
      ? Math.floor((base * Math.min(VENUE_PROMO_PERCENT_MAX_BP, promo.percentBp ?? 0)) / 10_000)
      : (promo.amountMinor ?? 0);
  return Math.min(base, Math.max(0, off));
}

/* ------------------------------------------------- the booking's reference */

/** A reference is this prefix and the first eight hex digits of the booking id. */
export const VENUE_BOOKING_REFERENCE_PREFIX = 'JB-';
const REFERENCE_DIGITS = 8;

/** The booking's reference, as both sides read it out: `JB-1A2B3C4D`. */
export function venueBookingReference(bookingId: string): string {
  return `${VENUE_BOOKING_REFERENCE_PREFIX}${bookingId
    .replaceAll('-', '')
    .slice(0, REFERENCE_DIGITS)
    .toUpperCase()}`;
}

/**
 * The id prefix a typed reference names (lower-case hex, as ids are stored),
 * or `null` when it is not a reference — with or without the prefix, any case,
 * spaces ignored.
 */
export function venueBookingReferencePrefix(typed: string): string | null {
  const compact = typed.replaceAll(/\s/gu, '').toUpperCase();
  const digits = compact.startsWith(VENUE_BOOKING_REFERENCE_PREFIX)
    ? compact.slice(VENUE_BOOKING_REFERENCE_PREFIX.length)
    : compact;
  return /^[0-9A-F]{8}$/u.test(digits) ? digits.toLowerCase() : null;
}

/** `GET /businesses/:businessId/venue-bookings/lookup?reference=`. */
export const VenueBookingLookupQuerySchema = z
  .object({ reference: z.string().trim().min(8).max(20) })
  .strict();
export const VenueBookingLookupSchema = z
  .object({ bookingIds: z.array(IdSchema).max(10) })
  .strict();
export type VenueBookingLookup = z.infer<typeof VenueBookingLookupSchema>;
