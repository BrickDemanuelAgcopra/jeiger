/**
 * Cost-share settlements and the RPS-loser charge — `CS-8`, `PAY-3`; PDD §13
 * "Settlement", §21 `event.charge_at`; ADR-009 question 2; P77 · TASK-077;
 * ADR-085.
 *
 * PDD §13 in one sentence: "on `event.confirmed`, a settlement job creates
 * PaymentIntents per participant for `share_pct × final_cost` at the configured
 * charge time (`event.charge_at = 'on_confirm' | 'T-24h' | 'after_event'`);
 * venue payout uses Stripe Connect transfers minus commission. RPS loser is
 * charged 100%." This file is that sentence as data and pure functions, so the
 * API, the consoles and the tests state each rule once.
 *
 * ## Two machines
 *
 * A **settlement** is one event's money: scheduled, collecting, collected, paid
 * out — or held, refunded, cancelled. A **charge** is one party's share of it:
 * scheduled, being charged, waiting for the payer, paid — or unpaid, cancelled,
 * refunded, disputed. They move for different reasons: one payer's declined
 * card is a charge that waits, not a settlement that failed.
 *
 * ## The money
 *
 * - The parties' amounts are `allocateMinor(total, pcts)` — exact to the cent,
 *   the same arithmetic the cost-share form previews. A 0% party is not charged.
 * - Each charge carries the platform's settlement commission as its fee
 *   (`commission_costshare`, or `commission_rps` when a game decided the
 *   shares); the payer pays exactly their share, and the fee comes out of the
 *   pot. The venue payout carries `commission_venue_booking` as its fee.
 *   {@link settlementPayoutFor} is the arithmetic.
 * - A deposit is `depositPct` of the total ({@link depositFor}). It is the part
 *   an organizer's cancellation does not refund once the venue has accepted the
 *   booking, where `settlement.deposit_retained_on_cancel` says so
 *   ({@link cancellationRefunds}).
 */

import { z } from 'zod';

import { allocateMinor } from './cost-share.js';
import type { Transaction } from './commerce.js';
import {
  CountryCodeSchema,
  CurrencyCodeSchema,
  IdSchema,
  IsoDateTimeSchema,
  MinorUnitsSchema,
} from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * The settlement machine
 * ---------------------------------------------------------------------------
 */

/**
 * `settlements.status`.
 *
 * - `scheduled` — the terms are fixed; waiting for `charge_due_at`.
 * - `collecting` — the charges have been asked for; some are still open.
 * - `collected` — every charge is paid, unpaid or cancelled; waiting to pay the venue.
 * - `on_hold` — a dispute, a venue that cannot be paid, or a booking the venue
 *   never accepted; nothing moves until the reason clears or finance decides.
 * - `paid_out` — the venue was transferred its share.
 * - `refunded` — the event was cancelled after money was taken; it went back
 *   (less a retained deposit).
 * - `cancelled` — the event was cancelled before anything was taken, or an
 *   administrator closed it.
 * - `not_required` — there is nobody to pay (no venue) or nothing to charge.
 */
export const SETTLEMENT_STATUSES = [
  'scheduled',
  'collecting',
  'collected',
  'on_hold',
  'paid_out',
  'refunded',
  'cancelled',
  'not_required',
] as const;
export const SettlementStatusSchema = z.enum(SETTLEMENT_STATUSES);
export type SettlementStatus = z.infer<typeof SettlementStatusSchema>;

/**
 * Every allowed transition (the `TRANSACTION_TRANSITIONS` shape). Nothing leaves
 * `paid_out`, `refunded`, `cancelled` or `not_required`: a dispute after the
 * payout is recorded on its charge, and a refund after it is a finance
 * adjustment rather than a settlement move.
 */
export const SETTLEMENT_TRANSITIONS: Readonly<
  Record<SettlementStatus, readonly SettlementStatus[]>
> = {
  scheduled: ['collecting', 'on_hold', 'cancelled'],
  collecting: ['collected', 'on_hold', 'refunded', 'cancelled'],
  collected: ['paid_out', 'on_hold', 'refunded', 'cancelled'],
  on_hold: ['scheduled', 'collecting', 'collected', 'paid_out', 'refunded', 'cancelled'],
  paid_out: [],
  refunded: [],
  cancelled: [],
  not_required: [],
};

export function canTransitionSettlement(from: SettlementStatus, to: SettlementStatus): boolean {
  return SETTLEMENT_TRANSITIONS[from].includes(to);
}

/** The statuses whose settlement can still move money. */
export const OPEN_SETTLEMENT_STATUSES: readonly SettlementStatus[] = [
  'scheduled',
  'collecting',
  'collected',
  'on_hold',
];

/**
 * Why a settlement is `on_hold` (non-null exactly then).
 *
 * - `dispute` — a card dispute opened on one of its charges (ADR-009 q2).
 * - `venue_not_payable` — the payee has no payouts-enabled Connect account,
 *   so nobody is charged for it (PRD §12 q462's rule, applied here). The payee
 *   is the venue, or the organizer of a venueless Meetup (TASK-222, q1342):
 *   the name stays, because a phone already released parses this catalogue
 *   with a strict enum.
 * - `venue_booking_not_accepted` — the payout came due and the venue never
 *   accepted (or cancelled) the booking; finance decides.
 */
export const SETTLEMENT_HOLD_REASONS = [
  'dispute',
  'venue_not_payable',
  'venue_booking_not_accepted',
] as const;
export const SettlementHoldReasonSchema = z.enum(SETTLEMENT_HOLD_REASONS);
export type SettlementHoldReason = z.infer<typeof SettlementHoldReasonSchema>;

/** Why a settlement ended without paying the venue in full. */
export const SETTLEMENT_CLOSE_REASONS = [
  'no_venue',
  'no_cost',
  'event_cancelled',
  'admin_cancelled',
  'admin_refunded',
] as const;
export const SettlementCloseReasonSchema = z.enum(SETTLEMENT_CLOSE_REASONS);
export type SettlementCloseReason = z.infer<typeof SettlementCloseReasonSchema>;

/** `settlements.payout_status` — the gift shape: whether the venue has been paid. */
export const SETTLEMENT_PAYOUT_STATUSES = ['none', 'pending', 'paid', 'failed'] as const;
export const SettlementPayoutStatusSchema = z.enum(SETTLEMENT_PAYOUT_STATUSES);
export type SettlementPayoutStatus = z.infer<typeof SettlementPayoutStatusSchema>;

/** `event.charge_at` — PDD §21 verbatim. */
export const SETTLEMENT_CHARGE_POLICIES = ['on_confirm', 'T-24h', 'after_event'] as const;
export const SettlementChargePolicySchema = z.enum(SETTLEMENT_CHARGE_POLICIES);
export type SettlementChargePolicy = z.infer<typeof SettlementChargePolicySchema>;

/*
 * ---------------------------------------------------------------------------
 * The charge machine
 * ---------------------------------------------------------------------------
 */

/**
 * `settlement_charges.status`.
 *
 * - `scheduled` — waiting for the settlement's charge time.
 * - `processing` — a PaymentIntent is being confirmed with a saved method.
 * - `action_required` — the payer must pay through the link (no saved method,
 *   a decline, or 3-D Secure a server cannot answer).
 * - `paid` — the money arrived.
 * - `unpaid` — `settlement.payment_window_hours` passed; not re-apportioned.
 * - `cancelled` — the settlement ended before this was paid.
 * - `refunded` / `partially_refunded` — money returned (a cancellation, a refund).
 * - `disputed` — the card network opened a dispute; `charged_back` if lost.
 */
export const SETTLEMENT_CHARGE_STATUSES = [
  'scheduled',
  'processing',
  'action_required',
  'paid',
  'unpaid',
  'cancelled',
  'refunded',
  'partially_refunded',
  'disputed',
  'charged_back',
] as const;
export const SettlementChargeStatusSchema = z.enum(SETTLEMENT_CHARGE_STATUSES);
export type SettlementChargeStatus = z.infer<typeof SettlementChargeStatusSchema>;

export const SETTLEMENT_CHARGE_TRANSITIONS: Readonly<
  Record<SettlementChargeStatus, readonly SettlementChargeStatus[]>
> = {
  scheduled: ['processing', 'action_required', 'cancelled'],
  processing: ['paid', 'action_required', 'cancelled'],
  action_required: ['processing', 'paid', 'unpaid', 'cancelled'],
  paid: ['refunded', 'partially_refunded', 'disputed'],
  partially_refunded: ['refunded', 'disputed'],
  disputed: ['paid', 'charged_back'],
  unpaid: [],
  cancelled: [],
  refunded: [],
  charged_back: [],
};

export function canTransitionSettlementCharge(
  from: SettlementChargeStatus,
  to: SettlementChargeStatus,
): boolean {
  return SETTLEMENT_CHARGE_TRANSITIONS[from].includes(to);
}

/** A charge nobody has finished with: the settlement is still collecting. */
export const OPEN_SETTLEMENT_CHARGE_STATUSES: readonly SettlementChargeStatus[] = [
  'scheduled',
  'processing',
  'action_required',
];

export function isOpenSettlementCharge(status: SettlementChargeStatus): boolean {
  return OPEN_SETTLEMENT_CHARGE_STATUSES.includes(status);
}

/** A charge whose money is (or was) held by the platform. */
export const PAID_SETTLEMENT_CHARGE_STATUSES: readonly SettlementChargeStatus[] = [
  'paid',
  'partially_refunded',
  'disputed',
];

/** Who moved a settlement or a charge, for the append-only log. */
export const SETTLEMENT_TRANSITION_ACTORS = ['user', 'admin', 'system', 'provider'] as const;
export type SettlementTransitionActor = (typeof SETTLEMENT_TRANSITION_ACTORS)[number];

/** Which row a `settlement_transitions` entry is about. */
export const SETTLEMENT_TRANSITION_SUBJECTS = ['settlement', 'charge'] as const;
export type SettlementTransitionSubject = (typeof SETTLEMENT_TRANSITION_SUBJECTS)[number];

/*
 * ---------------------------------------------------------------------------
 * Money
 * ---------------------------------------------------------------------------
 */

/** One party of an apportionment as the settlement reads it. */
export interface SettlementParty<K extends string = string> {
  readonly key: K;
  readonly pct: number;
}

/**
 * Each party's charge, exact to the cent (`allocateMinor`), with 0% parties
 * and 0-amount charges left out: a winner of an RPS Challenge is not charged
 * nothing, they are not charged.
 *
 * @throws RangeError when the percentages do not sum to 100.
 */
export function settlementChargeAmounts<K extends string>(
  total: number,
  parties: readonly SettlementParty<K>[],
): { readonly key: K; readonly pct: number; readonly amount: number }[] {
  const amounts = allocateMinor(
    total,
    parties.map((party) => party.pct),
  );
  return parties
    .map((party, index) => ({ key: party.key, pct: party.pct, amount: amounts[index] ?? 0 }))
    .filter((charge) => charge.pct > 0 && charge.amount > 0);
}

/** The instants a charge time is computed from. */
export interface SettlementTiming {
  readonly confirmedAt: Date;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
}

const HOUR_MS = 3_600_000;

/**
 * When the charges are asked for (PDD §21 `event.charge_at`).
 *
 * - `on_confirm` — at confirmation.
 * - `T-24h` — a day before the start; at confirmation when that is already past.
 * - `after_event` — at the end; at the start when there is no duration, and at
 *   confirmation when neither is known.
 *
 * Never earlier than confirmation: an event confirmed six hours before it
 * starts is charged at once under `T-24h`, not in the past.
 */
export function settlementChargeDueAt(
  policy: SettlementChargePolicy,
  timing: SettlementTiming,
): Date {
  const floor = timing.confirmedAt.getTime();
  let at = floor;
  if (policy === 'T-24h' && timing.startsAt !== null) {
    at = timing.startsAt.getTime() - 24 * HOUR_MS;
  } else if (policy === 'after_event') {
    at = (timing.endsAt ?? timing.startsAt)?.getTime() ?? floor;
  }
  return new Date(Math.max(floor, at));
}

/**
 * When the venue is paid: the end of the event (the start when there is no
 * duration), never before the charges were asked for.
 */
export function settlementPayoutDueAt(timing: SettlementTiming, chargeDueAt: Date): Date {
  const end = (timing.endsAt ?? timing.startsAt)?.getTime() ?? chargeDueAt.getTime();
  return new Date(Math.max(end, chargeDueAt.getTime()));
}

/** `depositPct` of the total, rounded down — a deposit never exceeds its percentage. */
export function depositFor(total: number, depositPct: number | null): number {
  if (depositPct === null || depositPct <= 0) return 0;
  return Math.floor((total * Math.min(depositPct, 100)) / 100);
}

/**
 * Split `total` in proportion to integer weights, exactly: floors first, the
 * cents left over to the largest remainders, ties to the earlier row. The
 * weighted twin of `allocateMinor`; all zeros split nothing.
 */
export function allocateByWeight(total: number, weights: readonly number[]): number[] {
  if (!Number.isSafeInteger(total) || total < 0) {
    throw new RangeError(`allocateByWeight: ${total} is not a safe non-negative amount`);
  }
  const sum = weights.reduce((acc, weight) => acc + weight, 0);
  if (weights.some((weight) => !Number.isSafeInteger(weight) || weight < 0)) {
    throw new RangeError('allocateByWeight: weights must be non-negative integers');
  }
  if (sum === 0) return weights.map(() => 0);
  if (total > sum) throw new RangeError('allocateByWeight: cannot allocate more than the weights');
  // total ≤ sum, so every product stays exact as long as total × weight is safe.
  const parts = weights.map((weight) => Math.floor((total * weight) / sum));
  let leftover = total - parts.reduce((acc, part) => acc + part, 0);
  const order = weights
    .map((weight, index) => ({ index, remainder: (total * weight) % sum }))
    .toSorted((a, b) => b.remainder - a.remainder || a.index - b.index);
  for (const { index } of order) {
    if (leftover === 0) break;
    parts[index] = (parts[index] ?? 0) + 1;
    leftover -= 1;
  }
  return parts;
}

/**
 * What an organizer's cancellation does to the money already taken.
 *
 * `paid` is each paid charge's refundable amount (paid less already refunded).
 * When the deposit is retained, `min(deposit, Σ paid)` is kept for the venue,
 * taken from the payers in proportion to what they paid; the rest is refunded.
 * Otherwise everything is refunded.
 */
export function cancellationRefunds(
  paid: readonly number[],
  deposit: number,
  retainDeposit: boolean,
): { readonly refunds: number[]; readonly retained: number } {
  const collected = paid.reduce((acc, amount) => acc + amount, 0);
  const retained = retainDeposit ? Math.min(Math.max(deposit, 0), collected) : 0;
  const kept = allocateByWeight(retained, paid);
  return { refunds: paid.map((amount, index) => amount - (kept[index] ?? 0)), retained };
}

/**
 * The venue's payout: gross is what was collected less the settlement
 * commission the charges carried; the venue commission comes out of that;
 * the transfer is what is left, never below zero.
 */
export function settlementPayoutFor(input: {
  readonly collected: number;
  readonly chargeFees: number;
  readonly venueCommission: number;
}): { readonly gross: number; readonly fee: number; readonly transfer: number } {
  const gross = Math.max(0, input.collected - Math.min(input.chargeFees, input.collected));
  const fee = Math.min(Math.max(input.venueCommission, 0), gross);
  return { gross, fee, transfer: gross - fee };
}

/*
 * ---------------------------------------------------------------------------
 * Invariants — the acceptance criterion, as a function
 * ---------------------------------------------------------------------------
 */

/** What `settlementViolations` reads of a settlement row. */
export interface SettlementFacts {
  readonly id: string;
  readonly status: SettlementStatus;
  readonly totalAmount: number;
  readonly holdReason: SettlementHoldReason | null;
  readonly payoutStatus: SettlementPayoutStatus;
  readonly payoutTransactionId: string | null;
  readonly retainedAmount: number;
}

/** What `settlementViolations` reads of a charge row. */
export interface SettlementChargeFacts {
  readonly id: string;
  readonly status: SettlementChargeStatus;
  readonly amount: number;
  readonly feeAmount: number;
  readonly refundedAmount: number;
  readonly transactionId: string | null;
}

export interface SettlementViolation {
  readonly rule: string;
  readonly detail: string;
}

/**
 * Everything that must be true of a settlement, its charges and the ledger rows
 * they cite. The database refuses most of it one row at a time; this states it
 * across rows, for the integration suite and the reconciliation report.
 *
 * @param ledger The `transactions` rows the charges and the payout cite, by id.
 */
export function settlementViolations(
  settlement: SettlementFacts,
  charges: readonly SettlementChargeFacts[],
  ledger: ReadonlyMap<
    string,
    Pick<Transaction, 'id' | 'type' | 'amount' | 'feeAmount' | 'status' | 'refundedAmount'>
  >,
): SettlementViolation[] {
  const violations: SettlementViolation[] = [];
  const add = (rule: string, detail: string): void => void violations.push({ rule, detail });

  if (
    settlement.status !== 'not_required' &&
    charges.length > 0 &&
    charges.reduce((acc, charge) => acc + charge.amount, 0) !== settlement.totalAmount
  ) {
    add('charges_sum_to_total', `charges do not sum to ${settlement.totalAmount}`);
  }
  if ((settlement.status === 'on_hold') !== (settlement.holdReason !== null)) {
    add(
      'hold_reason_iff_on_hold',
      `status ${settlement.status}, reason ${String(settlement.holdReason)}`,
    );
  }
  if (settlement.status === 'paid_out' && settlement.payoutStatus !== 'paid') {
    add('paid_out_means_paid', `status paid_out with payout ${settlement.payoutStatus}`);
  }
  if (settlement.retainedAmount > settlement.totalAmount) {
    add('retained_within_total', `retained ${settlement.retainedAmount}`);
  }

  let collected = 0;
  for (const charge of charges) {
    if (charge.feeAmount > charge.amount) add('fee_within_charge', charge.id);
    if (charge.refundedAmount > charge.amount) add('refund_within_charge', charge.id);
    const paid =
      PAID_SETTLEMENT_CHARGE_STATUSES.includes(charge.status) ||
      charge.status === 'refunded' ||
      charge.status === 'charged_back';
    const row = charge.transactionId === null ? undefined : ledger.get(charge.transactionId);
    if (paid) {
      if (row === undefined) {
        add('paid_charge_has_ledger_row', charge.id);
        continue;
      }
      if (row.type !== 'settlement') add('charge_row_is_settlement', `${charge.id} → ${row.type}`);
      if (row.amount !== charge.amount) {
        add('charge_matches_ledger', `${charge.id}: ${charge.amount} vs ${row.amount}`);
      }
      if (row.status === 'pending' || row.status === 'failed' || row.status === 'cancelled') {
        add('paid_charge_ledger_succeeded', `${charge.id}: ledger ${row.status}`);
      }
      if (charge.status !== 'charged_back') collected += charge.amount - charge.refundedAmount;
    } else if (row !== undefined && row.status === 'succeeded') {
      add('unpaid_charge_has_no_money', `${charge.id} is ${charge.status} with a succeeded row`);
    }
  }

  if (settlement.payoutTransactionId !== null) {
    const payout = ledger.get(settlement.payoutTransactionId);
    if (payout === undefined) add('payout_has_ledger_row', settlement.id);
    else {
      if (payout.type !== 'payout') add('payout_row_is_payout', payout.type);
      // Gross is what was collected less the charges' commission, so it can never
      // exceed what is still held for this settlement.
      if (payout.amount > collected) {
        add('payout_within_collected', `payout ${payout.amount} > collected ${collected}`);
      }
    }
  }
  if (settlement.payoutStatus === 'paid' && settlement.payoutTransactionId === null) {
    add('paid_payout_cites_row', settlement.id);
  }
  return violations;
}

/*
 * ---------------------------------------------------------------------------
 * Rules (the config rows' shapes)
 * ---------------------------------------------------------------------------
 */

/** An ascending list of whole hours, each within a month. */
export const SettlementHoursSchema = z
  .array(
    z
      .int()
      .min(1)
      .max(24 * 30),
  )
  .max(10)
  .refine((hours) => hours.every((hour, index) => index === 0 || hour > (hours[index - 1] ?? 0)), {
    message: 'Hours must be ascending.',
  });

/*
 * ---------------------------------------------------------------------------
 * Wire shapes
 * ---------------------------------------------------------------------------
 */

/** A pay-link token: 32 random bytes, base64url — the invitation token's recipe. */
export const SettlementPayTokenSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{43}$/u, 'Not a payment link token');

const chargeCommon = {
  id: IdSchema,
  settlementId: IdSchema,
  eventId: IdSchema,
  eventTitle: z.string().nullable(),
  currency: CurrencyCodeSchema,
  sharePct: z.int().min(0).max(100),
  amount: MinorUnitsSchema.nonnegative(),
  status: SettlementChargeStatusSchema,
  refundedAmount: MinorUnitsSchema.nonnegative(),
  /** When the charge was (or will be) asked for. */
  dueAt: IsoDateTimeSchema,
  /** When the payer's window closes; `null` until they were asked to pay. */
  payBy: IsoDateTimeSchema.nullable(),
  paidAt: IsoDateTimeSchema.nullable(),
} as const;

/** `GET /me/settlements` — a charge the caller owes or paid. */
export const MySettlementChargeSchema = z
  .object({
    ...chargeCommon,
    venueName: z.string().nullable(),
    /** Whether `POST /me/settlements/charges/:id/intent` would be accepted now. */
    payable: z.boolean(),
    /** The game decided this share (the RPS loser pays 100%). */
    decidedByRps: z.boolean(),
  })
  .strict();
export type MySettlementCharge = z.infer<typeof MySettlementChargeSchema>;

/** One party's line, as the organizer's Money view shows it — a name, never a contact. */
export const SettlementPartyLineSchema = z
  .object({
    chargeId: IdSchema,
    party: z.enum(['organizer', 'participant']),
    name: z.string(),
    sharePct: z.int().min(0).max(100),
    amount: MinorUnitsSchema.nonnegative(),
    status: SettlementChargeStatusSchema,
    refundedAmount: MinorUnitsSchema.nonnegative(),
    paidAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type SettlementPartyLine = z.infer<typeof SettlementPartyLineSchema>;

const settlementCommon = {
  id: IdSchema,
  eventId: IdSchema,
  eventTitle: z.string().nullable(),
  currency: CurrencyCodeSchema,
  totalAmount: MinorUnitsSchema.nonnegative(),
  status: SettlementStatusSchema,
  holdReason: SettlementHoldReasonSchema.nullable(),
  closeReason: SettlementCloseReasonSchema.nullable(),
  chargePolicy: SettlementChargePolicySchema,
  chargeDueAt: IsoDateTimeSchema,
  payoutDueAt: IsoDateTimeSchema,
  payoutStatus: SettlementPayoutStatusSchema,
  decidedByRps: z.boolean(),
  depositAmount: MinorUnitsSchema.nonnegative(),
  createdAt: IsoDateTimeSchema,
} as const;

/** `GET /events/:eventId/settlement` — the organizer's Money view (and a payer's own line). */
export const EventSettlementSchema = z
  .object({
    ...settlementCommon,
    venueBusinessId: IdSchema.nullable(),
    venueName: z.string().nullable(),
    collectedAmount: MinorUnitsSchema.nonnegative(),
    /** Every party for the organizer; the caller's own line only for a participant. */
    lines: z.array(SettlementPartyLineSchema),
    viewerIsOrganizer: z.boolean(),
  })
  .strict();
export type EventSettlement = z.infer<typeof EventSettlementSchema>;

export const MySettlementsSchema = z
  .object({
    /** What the caller owes or paid, newest first. */
    charges: z.array(MySettlementChargeSchema),
    /** Settlements of events the caller organizes. */
    organized: z.array(
      z
        .object({
          ...settlementCommon,
          collectedAmount: MinorUnitsSchema.nonnegative(),
          openCharges: z.int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type MySettlements = z.infer<typeof MySettlementsSchema>;

/** `GET /pay/:chargeId?t=` — what the pay-link page shows. No contact, no other party. */
export const PayLinkViewSchema = z
  .object({
    chargeId: IdSchema,
    eventTitle: z.string().nullable(),
    venueName: z.string().nullable(),
    eventStartsAt: IsoDateTimeSchema.nullable(),
    currency: CurrencyCodeSchema,
    amount: MinorUnitsSchema.nonnegative(),
    sharePct: z.int().min(0).max(100),
    status: SettlementChargeStatusSchema,
    payBy: IsoDateTimeSchema.nullable(),
    /** Whether `POST /pay/:chargeId/intent` would be accepted now. */
    payable: z.boolean(),
  })
  .strict();
export type PayLinkView = z.infer<typeof PayLinkViewSchema>;

/** `POST /pay/:chargeId/intent` body — the token in the body, never the query (the P53 rule). */
export const PayIntentRequestSchema = z.object({ token: SettlementPayTokenSchema }).strict();
export type PayIntentRequest = z.infer<typeof PayIntentRequestSchema>;

/** The answer to either intent route: what Stripe Elements confirms. */
export const PayIntentResultSchema = z
  .object({
    chargeId: IdSchema,
    transactionId: IdSchema,
    currency: CurrencyCodeSchema,
    amount: MinorUnitsSchema.nonnegative(),
    status: z.enum(['requires_payment', 'processing', 'succeeded']),
    /** Never logged. Null once the charge is paid. */
    clientSecret: z.string().nullable(),
  })
  .strict();
export type PayIntentResult = z.infer<typeof PayIntentResultSchema>;

/** `GET /businesses/:businessId/settlements` — the venue's payouts. No payer names. */
export const BusinessSettlementSchema = z
  .object({
    ...settlementCommon,
    collectedAmount: MinorUnitsSchema.nonnegative(),
    payoutGross: MinorUnitsSchema.nonnegative().nullable(),
    payoutFee: MinorUnitsSchema.nonnegative().nullable(),
    payoutAmount: MinorUnitsSchema.nonnegative().nullable(),
    retainedAmount: MinorUnitsSchema.nonnegative(),
    paidOutAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type BusinessSettlement = z.infer<typeof BusinessSettlementSchema>;

export const BusinessSettlementListSchema = z
  .object({ items: z.array(BusinessSettlementSchema), total: z.int().nonnegative() })
  .strict();

/** One charge as finance sees it. */
export const AdminSettlementChargeSchema = z
  .object({
    id: IdSchema,
    party: z.enum(['organizer', 'participant']),
    payerUserId: IdSchema.nullable(),
    participantId: IdSchema.nullable(),
    sharePct: z.int().min(0).max(100),
    amount: MinorUnitsSchema.nonnegative(),
    feeAmount: MinorUnitsSchema.nonnegative(),
    refundedAmount: MinorUnitsSchema.nonnegative(),
    status: SettlementChargeStatusSchema,
    attempts: z.int().nonnegative(),
    lastFailureCode: z.string().nullable(),
    transactionId: IdSchema.nullable(),
    payBy: IsoDateTimeSchema.nullable(),
    paidAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type AdminSettlementCharge = z.infer<typeof AdminSettlementChargeSchema>;

export const AdminSettlementSchema = z
  .object({
    ...settlementCommon,
    organizerUserId: IdSchema.nullable(),
    venueBusinessId: IdSchema.nullable(),
    /** TASK-222 (q1342): the organizer, when a venueless Meetup pays them; else `null`. */
    payeeUserId: IdSchema.nullable(),
    region: CountryCodeSchema.nullable(),
    stream: z.enum(['commission_costshare', 'commission_rps']),
    collectedAmount: MinorUnitsSchema.nonnegative(),
    retainedAmount: MinorUnitsSchema.nonnegative(),
    payoutTransactionId: IdSchema.nullable(),
    openDisputes: z.int().nonnegative(),
  })
  .strict();
export type AdminSettlement = z.infer<typeof AdminSettlementSchema>;

export const AdminSettlementTransitionSchema = z
  .object({
    subject: z.enum(SETTLEMENT_TRANSITION_SUBJECTS),
    subjectId: IdSchema,
    from: z.string().nullable(),
    to: z.string(),
    actorType: z.enum(SETTLEMENT_TRANSITION_ACTORS),
    reason: z.string(),
    at: IsoDateTimeSchema,
  })
  .strict();

export const AdminSettlementDetailSchema = z
  .object({
    settlement: AdminSettlementSchema,
    charges: z.array(AdminSettlementChargeSchema),
    transitions: z.array(AdminSettlementTransitionSchema),
    /** Whether each console action would be accepted now (the API applies the same rules). */
    actions: z
      .object({
        retryPayout: z.boolean(),
        releaseHold: z.boolean(),
        refund: z.boolean(),
        cancel: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type AdminSettlementDetail = z.infer<typeof AdminSettlementDetailSchema>;

export const AdminSettlementListSchema = z
  .object({
    items: z.array(AdminSettlementSchema),
    total: z.int().nonnegative(),
    totals: z.array(
      z
        .object({
          currency: CurrencyCodeSchema,
          total: MinorUnitsSchema.nonnegative(),
          collected: MinorUnitsSchema.nonnegative(),
          paidOut: MinorUnitsSchema.nonnegative(),
          refunded: MinorUnitsSchema.nonnegative(),
          count: z.int().nonnegative(),
        })
        .strict(),
    ),
  })
  .strict();
export type AdminSettlementList = z.infer<typeof AdminSettlementListSchema>;

/** Which console actions a settlement admits — one rule for the API and the console. */
export function settlementActions(input: {
  readonly status: SettlementStatus;
  readonly holdReason: SettlementHoldReason | null;
  readonly payoutStatus: SettlementPayoutStatus;
  readonly openDisputes: number;
  readonly paidCharges: number;
  readonly openCharges: number;
}): AdminSettlementDetail['actions'] {
  const open = OPEN_SETTLEMENT_STATUSES.includes(input.status);
  return {
    retryPayout:
      (input.status === 'collected' && input.payoutStatus === 'failed') ||
      (input.status === 'on_hold' && input.holdReason === 'venue_booking_not_accepted'),
    releaseHold: input.status === 'on_hold' && input.openDisputes === 0,
    refund: open && input.paidCharges > 0 && input.openDisputes === 0,
    cancel: open && input.paidCharges === 0,
  };
}
