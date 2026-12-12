/**
 * Paying a venue by QR, confirmed by the venue — TASK-282 (`EVT-26`, `BIZ-11`;
 * PRD §12 q1494–q1496, PDD §8.5d).
 *
 * Where the venue's country is in `venue.manual_payment_countries` and it keeps
 * an active payment profile, a court payment is the **manual QR rail**: the
 * organizer pays the venue's own QR Ph code (GCash, Maya, any bank app) and
 * sends the reference number, the amount and a photo of the receipt; the
 * venue's team checks its own wallet or bank history and answers **Received**
 * or **Not received**. JEIGER holds no money and charges no fee on this rail
 * (owner, 2026-12-12, q1495). A receipt image is never proof by itself: fake
 * GCash receipts are sold online, so the reference is unique across JEIGER and
 * the venue confirms against its own history.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const VENUE_PAYMENT_RAILS = ['card', 'manual_qr'] as const;
export const VenuePaymentRailSchema = z.enum(VENUE_PAYMENT_RAILS);
export type VenuePaymentRail = z.infer<typeof VenuePaymentRailSchema>;

/** Where the venue's QR sends the money — said to the organizer beside the code. */
export const VENUE_PAYMENT_WALLETS = ['gcash', 'maya', 'bank', 'qrph'] as const;
export const VenuePaymentWalletSchema = z.enum(VENUE_PAYMENT_WALLETS);
export type VenuePaymentWallet = z.infer<typeof VenuePaymentWalletSchema>;

/** The venue's answer to a proof. */
export const VENUE_PROOF_OUTCOMES = ['received', 'not_received'] as const;
export const VenueProofOutcomeSchema = z.enum(VENUE_PROOF_OUTCOMES);
export type VenueProofOutcome = z.infer<typeof VenueProofOutcomeSchema>;

export const VENUE_PAYMENT_NAME_MAX = 100;
export const VENUE_PAYMENT_INSTRUCTIONS_MAX = 500;
export const VENUE_PROOF_REFERENCE_MAX = 40;

/** `GET /businesses/:businessId/venue-payment-profile`. */
export const VenuePaymentProfileSchema = z
  .object({
    active: z.boolean(),
    qrMediaId: IdSchema.nullable(),
    /** A short-lived URL to the QR image; `null` without one. */
    qrUrl: z.string().nullable(),
    accountName: z.string().max(VENUE_PAYMENT_NAME_MAX),
    wallet: VenuePaymentWalletSchema,
    instructions: z.string().max(VENUE_PAYMENT_INSTRUCTIONS_MAX).nullable(),
    /** Whether bookings at this venue are paid this way now (the flag, the country and the profile). */
    inUse: z.boolean(),
  })
  .strict();
export type VenuePaymentProfile = z.infer<typeof VenuePaymentProfileSchema>;

/** `PUT /businesses/:businessId/venue-payment-profile`. */
export const VenuePaymentProfileWriteSchema = z
  .object({
    active: z.boolean(),
    qrMediaId: IdSchema.nullable(),
    accountName: z.string().trim().min(1).max(VENUE_PAYMENT_NAME_MAX),
    wallet: VenuePaymentWalletSchema,
    instructions: z.string().trim().max(VENUE_PAYMENT_INSTRUCTIONS_MAX).nullable(),
  })
  .strict()
  .refine((write) => !write.active || write.qrMediaId !== null, {
    message: 'Add the QR code before turning payment by QR on.',
    path: ['qrMediaId'],
  });
export type VenuePaymentProfileWrite = z.infer<typeof VenuePaymentProfileWriteSchema>;

/** `POST /events/:eventId/venue-payment/proof`: what the organizer paid. */
export const VenuePaymentProofWriteSchema = z
  .object({
    reference: z
      .string()
      .trim()
      .min(4)
      .max(VENUE_PROOF_REFERENCE_MAX)
      .regex(/^[A-Za-z0-9][A-Za-z0-9 -]*$/u, 'Letters, digits, spaces and dashes only.'),
    amountMinor: z.int().min(1).max(100_000_000_000),
    receiptMediaId: IdSchema,
  })
  .strict();
export type VenuePaymentProofWrite = z.infer<typeof VenuePaymentProofWriteSchema>;

/** `POST /businesses/:businessId/venue-bookings/:bookingId/payment`: the venue's answer. */
export const VenuePaymentDecisionWriteSchema = z
  .object({ outcome: VenueProofOutcomeSchema })
  .strict();
export type VenuePaymentDecisionWrite = z.infer<typeof VenuePaymentDecisionWriteSchema>;

/**
 * The reference as it is compared: case and spacing ignored, so `9012 345 678`
 * and `9012345678` are one reference and a re-used receipt is refused.
 */
export function venueProofReferenceKey(reference: string): string {
  return reference.toUpperCase().replaceAll(/[\s-]+/gu, '');
}

/**
 * Until when the venue may answer a proof sent at `now`: `confirmHours` later,
 * but never past the slot's start — an unanswered booking must not begin.
 */
export function venueManualConfirmBy(now: Date, confirmHours: number, slotStart: Date): Date {
  const by = now.getTime() + confirmHours * 3_600_000;
  return new Date(Math.max(now.getTime(), Math.min(by, slotStart.getTime())));
}

/** The manual rail's part of the organizer's payment view. */
export const VenueManualPaymentViewSchema = z
  .object({
    qrUrl: z.string().nullable(),
    accountName: z.string(),
    wallet: VenuePaymentWalletSchema,
    instructions: z.string().nullable(),
    proof: z
      .object({
        reference: z.string(),
        amountMinor: z.int().min(0),
        submittedAt: IsoDateTimeSchema,
        receiptUrl: z.string().nullable(),
      })
      .strict()
      .nullable(),
    /** Until when the venue may answer, once proof is sent. */
    confirmBy: IsoDateTimeSchema.nullable(),
    outcome: VenueProofOutcomeSchema.nullable(),
  })
  .strict();
export type VenueManualPaymentView = z.infer<typeof VenueManualPaymentViewSchema>;

/** What the venue's booking page shows of a manual payment. */
export const VenueBookingPaymentForVenueSchema = z
  .object({
    rail: VenuePaymentRailSchema,
    status: z.enum(['due', 'paid', 'refunded', 'void']),
    amountMinor: z.int().min(0),
    currency: z.string().length(3),
    dueAt: IsoDateTimeSchema,
    proof: z
      .object({
        reference: z.string(),
        amountMinor: z.int().min(0),
        submittedAt: IsoDateTimeSchema,
        receiptUrl: z.string().nullable(),
      })
      .strict()
      .nullable(),
    confirmBy: IsoDateTimeSchema.nullable(),
    outcome: VenueProofOutcomeSchema.nullable(),
    decidedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type VenueBookingPaymentForVenue = z.infer<typeof VenueBookingPaymentForVenueSchema>;
