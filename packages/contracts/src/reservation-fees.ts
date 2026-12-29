/**
 * Charging a no-show or late-cancellation fee (TASK-330 · `RST-8`; PRD §12
 * q1518, answering q537).
 *
 * A reservation already records what its policy says is owed (`feeDueMinor`,
 * fixed from the terms the guest agreed to at confirmation). Until this task
 * nothing moved money. Now a person at the venue who may manage reservations
 * decides, once, with a reason: charge it in full, charge part of it, or waive
 * it. **Nothing is charged automatically**, nothing above what the policy
 * fixed, and nothing after the window the platform sets.
 *
 * The rules are pure functions here so the dashboard draws exactly the
 * controls the service would accept, and words a refusal by its reason.
 */

import { z } from 'zod';

import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/** What a staff member may decide about a fee that is due. */
export const RESERVATION_FEE_DECISIONS = ['charge', 'waive'] as const;
export const ReservationFeeDecisionKindSchema = z.enum(RESERVATION_FEE_DECISIONS);
export type ReservationFeeDecisionKind = z.infer<typeof ReservationFeeDecisionKindSchema>;

/**
 * Where a decision stands. `pending` is a charge the bank has not answered
 * yet; `failed` is one that was declined or could not be made, after which the
 * staff member may decide again.
 */
export const RESERVATION_FEE_STATUSES = ['succeeded', 'pending', 'failed', 'waived'] as const;
export const ReservationFeeStatusSchema = z.enum(RESERVATION_FEE_STATUSES);
export type ReservationFeeStatus = z.infer<typeof ReservationFeeStatusSchema>;

/** A decision in one of these is the reservation's answer; a `failed` one is not. */
export const RESERVATION_FEE_SETTLED_STATUSES = ['succeeded', 'pending', 'waived'] as const;

export function reservationFeeSettled(statuses: readonly ReservationFeeStatus[]): boolean {
  return statuses.some((status) =>
    (RESERVATION_FEE_SETTLED_STATUSES as readonly string[]).includes(status),
  );
}

/**
 * `reservation.fee_charge_rules` — how long after a reservation ended a fee may
 * still be decided. No default: until the owner sets it, no fee can be charged
 * (a number that decides against a guest is never invented).
 */
export const ReservationFeeRulesSchema = z.object({ windowDays: z.int().min(1).max(180) }).strict();
export type ReservationFeeRules = z.infer<typeof ReservationFeeRulesSchema>;

export const RESERVATION_FEE_REASON_MIN = 3;
export const RESERVATION_FEE_REASON_MAX = 500;

/** `POST /businesses/:id/reservations/:reservationId/fee`. */
export const ReservationFeeDecisionWriteSchema = z
  .object({
    decision: ReservationFeeDecisionKindSchema,
    /** For `charge`: how much, in minor units. Omitted, it is the whole fee due. */
    amountMinor: z.int().positive().optional(),
    /** Why — recorded with the staff member's identity, and required for a waiver too. */
    reason: z.string().trim().min(RESERVATION_FEE_REASON_MIN).max(RESERVATION_FEE_REASON_MAX),
  })
  .strict()
  .refine((input) => input.decision === 'charge' || input.amountMinor === undefined, {
    message: 'A waiver charges nothing, so it names no amount.',
    path: ['amountMinor'],
  });
export type ReservationFeeDecisionWrite = z.infer<typeof ReservationFeeDecisionWriteSchema>;

/** Why a fee cannot be decided now. Closed, so each has its own sentence. */
export const RESERVATION_FEE_REFUSALS = [
  /** The policy fixed no fee for this reservation. */
  'nothing_due',
  /** `reservation.fee_charge_rules` is unset where the venue is. */
  'not_open',
  /** The window after the reservation has passed. */
  'window_closed',
  /** A decision already stands (charged, in flight, or waived). */
  'already_decided',
  /** More than the policy fixed. */
  'too_much',
  /** The guest held the table with no card, or the booking has no account. */
  'no_card',
  /** No `fee_schedule` row prices the platform's share. */
  'not_priced',
  /** The venue has no account a payout can be sent to. */
  'venue_not_payable',
] as const;
export type ReservationFeeRefusal = (typeof RESERVATION_FEE_REFUSALS)[number];

const DAY_MS = 86_400_000;

/** The last instant a fee for a reservation may be decided, or `null` with no rule or no end. */
export function reservationFeeDeadline(
  closedAt: Date | null,
  rules: ReservationFeeRules | null,
): Date | null {
  if (closedAt === null || rules === null) return null;
  return new Date(closedAt.getTime() + rules.windowDays * DAY_MS);
}

/**
 * Whether a fee may be decided, and why not — the first rule that refuses, in
 * a fixed order, so the dashboard and the service name the same one.
 *
 * `closedAt` is when the reservation ended as a no-show or a late cancel; the
 * window runs from there. `amountMinor` is asked only of a charge.
 */
export function reservationFeeRefusal(facts: {
  readonly feeDueMinor: number;
  readonly closedAt: Date | null;
  readonly now: Date;
  readonly rules: ReservationFeeRules | null;
  readonly settled: boolean;
  readonly hasCard: boolean;
  readonly decision?: ReservationFeeDecisionKind | undefined;
  readonly amountMinor?: number | undefined;
}): ReservationFeeRefusal | null {
  if (facts.feeDueMinor <= 0) return 'nothing_due';
  if (facts.settled) return 'already_decided';
  if (facts.rules === null) return 'not_open';
  const deadline = reservationFeeDeadline(facts.closedAt, facts.rules);
  if (deadline === null || facts.now.getTime() > deadline.getTime()) return 'window_closed';
  if (facts.decision === 'waive') return null;
  // A charge needs the card the policy was agreed beside; a waiver does not.
  if (facts.decision === 'charge' || facts.decision === undefined) {
    if (facts.decision === 'charge' && !facts.hasCard) return 'no_card';
    if (facts.amountMinor !== undefined && facts.amountMinor > facts.feeDueMinor) return 'too_much';
  }
  return null;
}

/* ------------------------------------------------- giving a charged fee back */

/**
 * Where a refund of a charged fee stands. `pending` is one the provider has not
 * been asked about yet, or has not answered; `failed` is one that could not be
 * made, after which the staff member may ask again.
 */
export const RESERVATION_FEE_REFUND_STATUSES = ['succeeded', 'pending', 'failed'] as const;
export const ReservationFeeRefundStatusSchema = z.enum(RESERVATION_FEE_REFUND_STATUSES);
export type ReservationFeeRefundStatus = z.infer<typeof ReservationFeeRefundStatusSchema>;

/**
 * `POST /businesses/:id/reservations/:reservationId/fee/refund`. A refund is
 * always the whole of what was charged, so it names no amount: how a part
 * refund divides between the venue and the platform is undecided (PRD §12
 * q1523).
 */
export const ReservationFeeRefundWriteSchema = z
  .object({
    /** Why — recorded with the staff member's identity, as the charge's reason is. */
    reason: z.string().trim().min(RESERVATION_FEE_REASON_MIN).max(RESERVATION_FEE_REASON_MAX),
  })
  .strict();
export type ReservationFeeRefundWrite = z.infer<typeof ReservationFeeRefundWriteSchema>;

/** Why a fee cannot be refunded. Closed, so each has its own sentence. */
export const RESERVATION_FEE_REFUND_REFUSALS = [
  /** No decision charged this fee: none was made, or the card was not charged. */
  'not_charged',
  /** The fee was waived, so no money moved. */
  'waived',
  /** The bank has not answered the charge yet. */
  'not_settled',
  /** A refund already stands: made, or on its way. */
  'already_refunded',
] as const;
export type ReservationFeeRefundRefusal = (typeof RESERVATION_FEE_REFUND_REFUSALS)[number];

/**
 * Whether one decision's fee may be refunded, and why not — the one rule for
 * the dashboard's button and the service's write. Only a charge that succeeded
 * and has no standing refund can be: a `failed` refund is kept and leaves it
 * open to another try.
 */
export function reservationFeeRefundRefusal(
  decision: {
    readonly decision: ReservationFeeDecisionKind;
    readonly status: ReservationFeeStatus;
    readonly refund: { readonly status: ReservationFeeRefundStatus } | null;
  } | null,
): ReservationFeeRefundRefusal | null {
  if (decision === null) return 'not_charged';
  if (decision.decision === 'waive' || decision.status === 'waived') return 'waived';
  if (decision.status === 'failed') return 'not_charged';
  if (decision.status === 'pending') return 'not_settled';
  if (decision.refund !== null && decision.refund.status !== 'failed') return 'already_refunded';
  return null;
}

/** A refund of a charged fee, as the venue's dashboard reads it. */
export const ReservationFeeRefundSchema = z
  .object({
    id: IdSchema,
    status: ReservationFeeRefundStatusSchema,
    /** What is given back: the whole charge. */
    amountMinor: z.int().min(0),
    reason: z.string(),
    /** The staff member who asked for it. */
    refundedBy: IdSchema,
    /** The provider's or the platform's word for a failure, when there is one. */
    failureCode: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ReservationFeeRefund = z.infer<typeof ReservationFeeRefundSchema>;

/** One decision, as the venue's dashboard reads it. */
export const ReservationFeeDecisionSchema = z
  .object({
    id: IdSchema,
    decision: ReservationFeeDecisionKindSchema,
    status: ReservationFeeStatusSchema,
    /** What was charged (or would have been); `0` for a waiver. */
    amountMinor: z.int().min(0),
    /** The platform's share of it. The venue receives the rest. */
    platformFeeMinor: z.int().min(0),
    currency: CurrencyCodeSchema,
    reason: z.string(),
    /** The staff member who decided. */
    decidedBy: IdSchema,
    /** Whether the venue's share has been sent. `false` while it waits or is being retried. */
    paidOut: z.boolean(),
    /** The provider's or the platform's word for a failure, when there is one. */
    failureCode: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    /** The newest refund asked for this charge, or `null` when none was. */
    refund: ReservationFeeRefundSchema.nullable(),
  })
  .strict();
export type ReservationFeeDecision = z.infer<typeof ReservationFeeDecisionSchema>;

/** `GET /businesses/:id/reservations/:reservationId/fee`. */
export const ReservationFeeViewSchema = z
  .object({
    /** What the policy fixed as owed. `0` when nothing is. */
    dueMinor: z.int().min(0),
    currency: CurrencyCodeSchema.nullable(),
    /** Whether the guest held the table with a card. A waiver needs none. */
    hasCard: z.boolean(),
    /** The last instant to decide, or `null` when no window applies. */
    decideBy: IsoDateTimeSchema.nullable(),
    /** Why nothing can be decided now, or `null` when it can. */
    refusal: z.enum(RESERVATION_FEE_REFUSALS).nullable(),
    /** Every decision, newest first. A failed charge is kept beside the one that followed. */
    decisions: z.array(ReservationFeeDecisionSchema),
  })
  .strict();
export type ReservationFeeView = z.infer<typeof ReservationFeeViewSchema>;
