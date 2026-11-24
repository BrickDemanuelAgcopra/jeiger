/**
 * Rain checks and lost-time credits — TASK-243f (`RST-7`; PRD §12 q1350,
 * ADR-181 §5).
 *
 * A **rain check** is what a golf course gives a booking its weather or a
 * closure cut short; a **lost-time** credit is what a bowling center gives for
 * lane time lost to a fault. Either is a record the venue's staff issue, held
 * by the organizer of the booking it was issued for, and redeemed only against
 * a later booking of the same organizer **at the same venue**. It is worth one
 * of: an amount of money (`value`, in the venue's currency), player places
 * (`places`) or minutes (`minutes`). It is never a cash refund and never
 * becomes one: no path pays it out, and a value check whose own booking was
 * refunded can no longer be redeemed, so the two never stack.
 *
 * The rules here are pure so the service, the dashboard and the event page
 * read one answer.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const VENUE_RAIN_CHECK_KINDS = ['rain_check', 'lost_time'] as const;
export const VenueRainCheckKindSchema = z.enum(VENUE_RAIN_CHECK_KINDS);
export type VenueRainCheckKind = z.infer<typeof VenueRainCheckKindSchema>;

export const VENUE_RAIN_CHECK_REASONS = [
  'closure',
  'weather',
  'interrupted_round',
  'lane_fault',
  'other',
] as const;
export const VenueRainCheckReasonSchema = z.enum(VENUE_RAIN_CHECK_REASONS);
export type VenueRainCheckReason = z.infer<typeof VenueRainCheckReasonSchema>;

export const VENUE_RAIN_CHECK_UNITS = ['value', 'places', 'minutes'] as const;
export const VenueRainCheckUnitSchema = z.enum(VENUE_RAIN_CHECK_UNITS);
export type VenueRainCheckUnit = z.infer<typeof VenueRainCheckUnitSchema>;

/** A ceiling that only catches a typo (minor units, places or minutes). */
export const VENUE_RAIN_CHECK_AMOUNT_MAX = 1_000_000_000;
export const VENUE_RAIN_CHECK_RESTRICTIONS_MAX = 300;

const restrictions = z.string().trim().min(1).max(VENUE_RAIN_CHECK_RESTRICTIONS_MAX).nullable();

/** One check, issued by hand for one booking (an interrupted round, lost lane time). */
export const VenueRainCheckIssueSchema = z
  .object({
    kind: VenueRainCheckKindSchema,
    reason: VenueRainCheckReasonSchema,
    unit: VenueRainCheckUnitSchema,
    amount: z.int().min(1).max(VENUE_RAIN_CHECK_AMOUNT_MAX),
    restrictions,
    expiresAt: IsoDateTimeSchema,
  })
  .strict()
  .refine((issue) => issue.unit !== 'minutes' || issue.kind === 'lost_time', {
    path: ['unit'],
    message: 'Minutes are lost time; a rain check is worth money or places.',
  });
export type VenueRainCheckIssue = z.infer<typeof VenueRainCheckIssueSchema>;

/**
 * A closure: every booking standing in the window gets a rain check — the
 * amount it paid where it paid the venue, otherwise its places.
 */
export const VenueRainCheckClosureSchema = z
  .object({
    from: IsoDateTimeSchema,
    to: IsoDateTimeSchema,
    reason: z.enum(['closure', 'weather']),
    restrictions,
    expiresAt: IsoDateTimeSchema,
  })
  .strict()
  .refine((closure) => Date.parse(closure.to) > Date.parse(closure.from), {
    path: ['to'],
    message: 'A closure must end after it starts.',
  });
export type VenueRainCheckClosure = z.infer<typeof VenueRainCheckClosureSchema>;

export const VenueRainCheckRedeemSchema = z
  .object({
    bookingId: IdSchema,
    amount: z.int().min(1).max(VENUE_RAIN_CHECK_AMOUNT_MAX),
  })
  .strict();
export type VenueRainCheckRedeem = z.infer<typeof VenueRainCheckRedeemSchema>;

export const VENUE_RAIN_CHECK_STATUSES = ['open', 'used', 'expired', 'void'] as const;
export type VenueRainCheckStatus = (typeof VENUE_RAIN_CHECK_STATUSES)[number];

export const VenueRainCheckRedemptionSchema = z
  .object({
    bookingId: IdSchema,
    amount: z.int().min(1),
    redeemedAt: IsoDateTimeSchema,
  })
  .strict();
export type VenueRainCheckRedemption = z.infer<typeof VenueRainCheckRedemptionSchema>;

export const VenueRainCheckSchema = z
  .object({
    id: IdSchema,
    businessId: IdSchema,
    /** The booking it was issued for. */
    bookingId: IdSchema,
    kind: VenueRainCheckKindSchema,
    reason: VenueRainCheckReasonSchema,
    unit: VenueRainCheckUnitSchema,
    amount: z.int().min(1),
    /** Set exactly when `unit` is `value`. */
    currency: z.string().length(3).nullable(),
    remaining: z.int().min(0),
    restrictions: z.string().nullable(),
    expiresAt: IsoDateTimeSchema,
    issuedAt: IsoDateTimeSchema,
    status: z.enum(VENUE_RAIN_CHECK_STATUSES),
    redemptions: z.array(VenueRainCheckRedemptionSchema),
  })
  .strict();
export type VenueRainCheck = z.infer<typeof VenueRainCheckSchema>;

export const VenueRainCheckClosureResultSchema = z
  .object({
    issued: z.array(VenueRainCheckSchema),
    /** Bookings in the window that already had a rain check. */
    alreadyIssued: z.int().min(0),
  })
  .strict();
export type VenueRainCheckClosureResult = z.infer<typeof VenueRainCheckClosureResultSchema>;

/** What is left once the redemptions are taken off; never below zero. */
export function venueRainCheckRemaining(
  amount: number,
  redemptions: readonly { readonly amount: number }[],
): number {
  return Math.max(0, amount - redemptions.reduce((sum, used) => sum + used.amount, 0));
}

/** The state a reader sees: void first (the booking was refunded), then used, then expired. */
export function venueRainCheckStatus(check: {
  readonly remaining: number;
  readonly expiresAt: Date;
  readonly void: boolean;
  readonly now: Date;
}): VenueRainCheckStatus {
  if (check.void) return 'void';
  if (check.remaining === 0) return 'used';
  if (check.expiresAt.getTime() <= check.now.getTime()) return 'expired';
  return 'open';
}

export type VenueRainCheckRefusal =
  | 'void'
  | 'used'
  | 'expired'
  | 'too_much'
  | 'other_venue'
  | 'other_holder'
  | 'same_booking'
  | 'not_standing';

/**
 * Why a redemption is refused, or `null` when it may be written. The target
 * is a later booking of the same holder at the same venue, still standing.
 */
export function venueRainCheckRefusal(input: {
  readonly check: {
    readonly businessId: string;
    readonly bookingId: string;
    readonly holderUserId: string;
    readonly remaining: number;
    readonly expiresAt: Date;
    readonly void: boolean;
  };
  readonly target: {
    readonly id: string;
    readonly businessId: string;
    readonly organizerUserId: string | null;
    readonly standing: boolean;
  };
  readonly amount: number;
  readonly now: Date;
}): VenueRainCheckRefusal | null {
  const { check, target } = input;
  const status = venueRainCheckStatus({ ...check, now: input.now });
  if (status !== 'open') return status;
  if (target.businessId !== check.businessId) return 'other_venue';
  if (target.id === check.bookingId) return 'same_booking';
  if (target.organizerUserId !== check.holderUserId) return 'other_holder';
  if (!target.standing) return 'not_standing';
  if (input.amount > check.remaining) return 'too_much';
  return null;
}

/** The words a refusal gets, on the dashboard and in the API's message. */
export const VENUE_RAIN_CHECK_REFUSAL_TEXT: Record<VenueRainCheckRefusal, string> = {
  void: 'This rain check’s booking was refunded, so it cannot be redeemed as well.',
  used: 'This rain check has been used up.',
  expired: 'This rain check has expired.',
  too_much: 'That is more than this rain check has left.',
  other_venue: 'A rain check is redeemed only at the venue that issued it.',
  other_holder: 'A rain check is redeemed only on a booking of the organizer it was issued to.',
  same_booking: 'A rain check is redeemed against a later booking, not the one it was issued for.',
  not_standing: 'That booking is not standing (requested, held or accepted).',
};
