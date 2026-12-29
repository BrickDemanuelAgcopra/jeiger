/**
 * Money to take back from a payee after they were paid (TASK-340 · `MON-6`,
 * PRD §12 q467, q484).
 *
 * When a charge is lost to a dispute after its payee's share was already
 * transferred, the platform is out that share. A **recovery** records what is
 * owed. It is settled in two ways, in this order:
 *
 * 1. the transfer is **reversed** at the provider, when the payee's account
 *    still holds the money;
 * 2. what is left is **offset** against the payee's later payouts, oldest
 *    debt first, until nothing is owed.
 *
 * Nothing is ever charged to a payee's card and no payout goes negative: an
 * offset takes at most what the payout was going to send. The arithmetic is
 * pure and property-tested: once the payee's later payouts add up to the
 * debt, the platform is whole.
 */

import { z } from 'zod';

import { IdSchema, IsoDateTimeSchema } from './primitives.js';

export const PAYEE_RECOVERY_REASONS = ['dispute', 'refund'] as const;
export type PayeeRecoveryReason = (typeof PAYEE_RECOVERY_REASONS)[number];

export const PAYEE_RECOVERY_STATUSES = ['open', 'recovered', 'written_off'] as const;
export const PayeeRecoveryStatusSchema = z.enum(PAYEE_RECOVERY_STATUSES);
export type PayeeRecoveryStatus = z.infer<typeof PayeeRecoveryStatusSchema>;

/** How a part of a recovery came back. */
export const PAYEE_RECOVERY_ENTRY_KINDS = ['reversal', 'offset'] as const;
export type PayeeRecoveryEntryKind = (typeof PAYEE_RECOVERY_ENTRY_KINDS)[number];

export interface OpenRecovery {
  readonly id: string;
  /** What is still owed on it: its amount less what has come back. */
  readonly outstandingMinor: number;
}

/**
 * What to take from a payout of `netMinor` for these open recoveries, given
 * oldest first: each in turn, as much as it is owed, until the payout is
 * used up. Never more than the payout, never more than a recovery is owed.
 */
export function offsetRecoveries(
  open: readonly OpenRecovery[],
  netMinor: number,
): { deductMinor: number; lines: { recoveryId: string; amountMinor: number }[] } {
  let left = Number.isInteger(netMinor) && netMinor > 0 ? netMinor : 0;
  const lines: { recoveryId: string; amountMinor: number }[] = [];
  for (const recovery of open) {
    if (left === 0) break;
    const take = Math.min(left, Math.max(0, recovery.outstandingMinor));
    if (take === 0) continue;
    lines.push({ recoveryId: recovery.id, amountMinor: take });
    left -= take;
  }
  return { deductMinor: lines.reduce((sum, line) => sum + line.amountMinor, 0), lines };
}

/**
 * What a lost charge takes back from its payee: the charge's amount, but never
 * more than the payee was actually sent for it and has not already been asked
 * to return.
 */
export function recoveryOwedMinor(input: {
  readonly lostMinor: number;
  readonly transferredMinor: number;
  readonly alreadyClaimedMinor: number;
}): number {
  return Math.max(0, Math.min(input.lostMinor, input.transferredMinor - input.alreadyClaimedMinor));
}

export const PayeeRecoverySchema = z
  .object({
    id: IdSchema,
    payeeId: IdSchema,
    currency: z.string().length(3),
    reason: z.enum(PAYEE_RECOVERY_REASONS),
    amountMinor: z.int().min(1),
    recoveredMinor: z.int().min(0),
    status: PayeeRecoveryStatusSchema,
    chargeTransactionId: IdSchema,
    payoutTransactionId: IdSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type PayeeRecovery = z.infer<typeof PayeeRecoverySchema>;

export const PayeeRecoveryListSchema = z
  .object({
    items: z.array(PayeeRecoverySchema),
    /** Still owed, per currency, over every open recovery — not only those listed. */
    outstanding: z.array(
      z.object({ currency: z.string().length(3), amountMinor: z.int().min(0) }).strict(),
    ),
  })
  .strict();
export type PayeeRecoveryList = z.infer<typeof PayeeRecoveryListSchema>;

/* --------------------------------------------- a business's earnings statement */

/**
 * `GET /businesses/:id/earnings` — everything the platform paid, or is paying,
 * this business in a range, from the one ledger: each payout with what it was
 * for, the gross, the platform's share and what was sent; totals per currency;
 * and what the business still owes back after a lost charge.
 *
 * `sentMinor` is `gross − fee`. A payout from which a debt was held back sent
 * less than that; the difference is in `heldBackMinor`.
 */
export const BusinessEarningsSchema = z
  .object({
    from: z.iso.date(),
    to: z.iso.date(),
    lines: z.array(
      z
        .object({
          id: IdSchema,
          at: IsoDateTimeSchema,
          /** What the payout was for: `gift`, `voucher_payout`, `settlement`, … */
          kind: z.string(),
          status: z.string(),
          currency: z.string().length(3),
          grossMinor: z.int().min(0),
          feeMinor: z.int().min(0),
          sentMinor: z.int().min(0),
          heldBackMinor: z.int().min(0),
        })
        .strict(),
    ),
    totals: z.array(
      z
        .object({
          currency: z.string().length(3),
          /** Payouts that went out. */
          grossMinor: z.int().min(0),
          feeMinor: z.int().min(0),
          sentMinor: z.int().min(0),
          heldBackMinor: z.int().min(0),
          /** Payouts recorded and not yet sent. */
          pendingMinor: z.int().min(0),
        })
        .strict(),
    ),
    owedBack: z.array(
      z.object({ currency: z.string().length(3), amountMinor: z.int().min(0) }).strict(),
    ),
  })
  .strict();
export type BusinessEarnings = z.infer<typeof BusinessEarningsSchema>;

export interface EarningsLineInput {
  readonly currency: string;
  readonly status: string;
  readonly grossMinor: number;
  readonly feeMinor: number;
  readonly heldBackMinor: number;
}

/** Totals per currency. Only a payout that went out counts as sent; a pending one is shown apart. */
export function earningsTotals(lines: readonly EarningsLineInput[]): BusinessEarnings['totals'] {
  const totals = new Map<string, BusinessEarnings['totals'][number]>();
  for (const line of lines) {
    const row = totals.get(line.currency) ?? {
      currency: line.currency,
      grossMinor: 0,
      feeMinor: 0,
      sentMinor: 0,
      heldBackMinor: 0,
      pendingMinor: 0,
    };
    const net = Math.max(0, line.grossMinor - line.feeMinor);
    if (line.status === 'succeeded') {
      row.grossMinor += line.grossMinor;
      row.feeMinor += line.feeMinor;
      row.heldBackMinor += line.heldBackMinor;
      row.sentMinor += Math.max(0, net - line.heldBackMinor);
    } else if (line.status === 'pending') {
      row.pendingMinor += net;
    }
    totals.set(line.currency, row);
  }
  return [...totals.values()].toSorted((a, b) => a.currency.localeCompare(b.currency));
}
