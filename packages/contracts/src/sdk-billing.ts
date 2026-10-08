/**
 * SDK billing (TASK-107d · `MON-4` "SDK licensing"; feature map §39 "SDK
 * license manager, keys, usage metering, revenue-share"; ADR-173).
 *
 * A licence owes two kinds of bill, each one per **UTC month**:
 *
 * - its **invoice** — the `sdk_licence` `fee_schedule` row, keyed on the
 *   licensee partner, applied to the month's **metered engine calls** (the
 *   public API's call-count base, `apiOverageBase`): a `fixed` row is a flat
 *   licence fee, a `pct` row prices each call in ten-thousandths of a minor
 *   unit, `min` is a monthly minimum and a `tiered` row a volume ladder. It is
 *   raised once the month has ended and its usage is closed
 *   ({@link sdkBillingMonths}; PRD §12 q1193);
 * - its **rev-share statement** — the gross revenue the licensee **declares**
 *   it made with the engines that month, priced by the `sdk_rev_share` row in
 *   the declared currency and capped at the gross ({@link sdkRevShareTermsOf};
 *   q1194). JEIGER cannot see a licensee's revenue, so the statement is the
 *   licensee's word; one per month, never amended (q1195).
 *
 * Both are charged off-session to the licence's **payer** (a member holding
 * `permission.billing.manage` with a saved card); a decline makes the licence
 * `past_due`, and its keys are refused (402 `past_due`) until the failed bill
 * is paid by hand (q1196). Nothing here is prorated: a month the licence's
 * term touches after it was first activated is owed whole.
 */

import { z } from 'zod';

import { applyFee, type AppliedFee, type FeeScheduleRow } from './fees.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Catalogues
 * ---------------------------------------------------------------------------
 */

/** `licence` — the monthly invoice; `rev_share` — the declared statement. */
export const SDK_INVOICE_KINDS = ['licence', 'rev_share'] as const;
export const SdkInvoiceKindSchema = z.enum(SDK_INVOICE_KINDS);
export type SdkInvoiceKind = z.infer<typeof SdkInvoiceKindSchema>;

/**
 * - `pending` — raised, owes something, not yet paid (a charge may be in flight);
 * - `paid` — the money arrived;
 * - `failed` — declined, no card or no payer: the licence is `past_due` until
 *   it is paid by hand;
 * - `nothing_due` — priced at zero (no row, a row in another currency, or a
 *   row that charges nothing); never a charge.
 */
export const SDK_INVOICE_STATUSES = ['pending', 'paid', 'failed', 'nothing_due'] as const;
export const SdkInvoiceStatusSchema = z.enum(SDK_INVOICE_STATUSES);
export type SdkInvoiceStatus = z.infer<typeof SdkInvoiceStatusSchema>;

/** Beside the licence's state, never one of them: no administrator decided it (q1196). */
export const SDK_BILLING_STATUSES = ['current', 'past_due'] as const;
export const SdkBillingStatusSchema = z.enum(SDK_BILLING_STATUSES);
export type SdkBillingStatus = z.infer<typeof SdkBillingStatusSchema>;

/** Only a failed bill is paid by hand; a pending one is the run's. */
export function sdkInvoicePayable(status: SdkInvoiceStatus): boolean {
  return status === 'failed';
}

/** Settled for good: the money arrived, or nothing was owed. */
export function sdkInvoiceSettled(status: SdkInvoiceStatus): boolean {
  return status === 'paid' || status === 'nothing_due';
}

/*
 * ---------------------------------------------------------------------------
 * Which months a licence owes (q1193)
 * ---------------------------------------------------------------------------
 */

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/u;
export const SdkBillingMonthSchema = z.string().regex(MONTH_PATTERN);

/** `YYYY-MM` of an instant, in UTC. */
export function sdkMonthOf(at: Date): string {
  return at.toISOString().slice(0, 7);
}

/** The month after `YYYY-MM`. */
export function sdkNextMonth(month: string): string {
  const year = Number(month.slice(0, 4));
  const index = Number(month.slice(5, 7));
  return index === 12
    ? `${String(year + 1).padStart(4, '0')}-01`
    : `${month.slice(0, 4)}-${String(index + 1).padStart(2, '0')}`;
}

/** A month's first instant and the next month's, in UTC. */
export function sdkMonthBounds(month: string): { readonly from: Date; readonly until: Date } {
  return {
    from: new Date(`${month}-01T00:00:00.000Z`),
    until: new Date(`${sdkNextMonth(month)}-01T00:00:00.000Z`),
  };
}

/** What {@link sdkBillingMonths} reads of a licence. */
export interface SdkBillableTerm {
  /** The term's first UTC day, `YYYY-MM-DD`. */
  readonly startsOn: string;
  /** Its last UTC day, inclusive, or `null` for none. */
  readonly endsOn: string | null;
  /** The first activation; `null` for a licence never activated, which owes nothing. */
  readonly activatedAt: Date | null;
  /** When it was ended, if it was. */
  readonly endedAt: Date | null;
}

/**
 * The months a licence owes an invoice for by `now`, ascending: every UTC
 * month that **has ended** and that its **billable span** touches — from the
 * later of its first day and its first activation, to the earlier of its last
 * day and the day it was ended. A licence never activated owes nothing; a
 * suspended month is still owed (a suspension stops calls, not the contract);
 * the month in progress is never owed, because its calls are not counted yet.
 */
export function sdkBillingMonths(licence: SdkBillableTerm, now: Date): string[] {
  if (licence.activatedAt === null) return [];
  const activatedOn = licence.activatedAt.toISOString().slice(0, 10);
  const first = licence.startsOn > activatedOn ? licence.startsOn : activatedOn;
  const endedOn = licence.endedAt?.toISOString().slice(0, 10) ?? null;
  const last = [licence.endsOn, endedOn]
    .filter((day): day is string => day !== null)
    .reduce<string | null>(
      (earliest, day) => (earliest === null || day < earliest ? day : earliest),
      null,
    );
  if (last !== null && last < first) return [];

  const current = sdkMonthOf(now);
  const lastMonth = last === null ? null : last.slice(0, 7);
  // The first month not owed: the month in progress, or the one after the span's last.
  const stop = lastMonth !== null && lastMonth < current ? sdkNextMonth(lastMonth) : current;
  const months: string[] = [];
  for (let month = first.slice(0, 7); month < stop; month = sdkNextMonth(month)) {
    months.push(month);
  }
  return months;
}

/*
 * ---------------------------------------------------------------------------
 * The arithmetic (q1193, q1194)
 * ---------------------------------------------------------------------------
 */

type PricingRow = Pick<FeeScheduleRow, 'feeType' | 'value' | 'tiers' | 'min' | 'max'>;

export interface SdkInvoiceTerms {
  readonly amountMinor: number;
  readonly status: 'pending' | 'nothing_due';
}

const termsOf = (amountMinor: number): SdkInvoiceTerms => ({
  amountMinor,
  status: amountMinor > 0 ? 'pending' : 'nothing_due',
});

/**
 * A month's licence fee: the `sdk_licence` row applied to the month's metered
 * calls. No row prices nothing.
 */
export function sdkLicenceFeeOf(row: PricingRow | null, calls: number): AppliedFee {
  if (row === null) return { feeAmount: 0, rawAmount: 0, clampedBy: null };
  return applyFee(row, calls);
}

export function sdkLicenceInvoiceTermsOf(row: PricingRow | null, calls: number): SdkInvoiceTerms {
  return termsOf(sdkLicenceFeeOf(row, calls).feeAmount);
}

/**
 * JEIGER's share of a declared gross: the `sdk_rev_share` row applied to it,
 * **capped at the gross** — a share is never more than the revenue it is a
 * share of, whatever `min` or `fixed` the row carries. No row prices nothing.
 */
export function sdkRevShareOf(row: PricingRow | null, grossMinor: number): number {
  if (row === null) return 0;
  return Math.min(applyFee(row, grossMinor).feeAmount, grossMinor);
}

export function sdkRevShareTermsOf(row: PricingRow | null, grossMinor: number): SdkInvoiceTerms {
  return termsOf(sdkRevShareOf(row, grossMinor));
}

/*
 * ---------------------------------------------------------------------------
 * The wire
 * ---------------------------------------------------------------------------
 */

/** The largest gross one statement may declare: a bound on a typo, not a price. */
export const SDK_REV_SHARE_GROSS_CEILING = 100_000_000_000;

/** The licensee's rev-share statement for one ended month (q1195). */
export const SdkRevShareDeclarationSchema = z
  .object({
    month: SdkBillingMonthSchema,
    grossMinor: MinorUnitsSchema.min(0).max(SDK_REV_SHARE_GROSS_CEILING),
    currency: CurrencyCodeSchema,
  })
  .strict();
export type SdkRevShareDeclaration = z.infer<typeof SdkRevShareDeclarationSchema>;

export const SdkInvoiceSchema = z
  .object({
    id: IdSchema,
    licenceId: IdSchema,
    kind: SdkInvoiceKindSchema,
    month: SdkBillingMonthSchema,
    /** A licence invoice's metered calls; `null` on a statement. */
    calls: z.int().min(0).nullable(),
    /** A statement's declared gross; `null` on a licence invoice. */
    grossMinor: MinorUnitsSchema.min(0).nullable(),
    /** `null` only for a licence month no `sdk_licence` row priced. */
    currency: CurrencyCodeSchema.nullable(),
    amountMinor: MinorUnitsSchema.min(0),
    status: SdkInvoiceStatusSchema,
    attempts: z.int().min(0),
    lastError: z.string().nullable(),
    createdAt: IsoDateTimeSchema,
    paidAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type SdkInvoice = z.infer<typeof SdkInvoiceSchema>;

/** The console's bill: who it is to, who pays, what priced it and the ledger row in flight. */
export const AdminSdkInvoiceSchema = SdkInvoiceSchema.extend({
  partnerId: IdSchema,
  businessId: IdSchema,
  payerUserId: IdSchema.nullable(),
  feeScheduleId: IdSchema.nullable(),
  transactionId: IdSchema.nullable(),
  /** Who declared a statement; `null` on an invoice, or once they were erased. */
  declaredBy: IdSchema.nullable(),
}).strict();
export type AdminSdkInvoice = z.infer<typeof AdminSdkInvoiceSchema>;

export const SdkInvoiceListSchema = z
  .object({ items: z.array(SdkInvoiceSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type SdkInvoiceList = z.infer<typeof SdkInvoiceListSchema>;

export const AdminSdkInvoiceListSchema = z
  .object({ items: z.array(AdminSdkInvoiceSchema), nextAfter: IdSchema.nullable() })
  .strict();
export type AdminSdkInvoiceList = z.infer<typeof AdminSdkInvoiceListSchema>;

/** Paying a failed bill by hand: one of the caller's own saved cards, or the client confirms. */
export const SdkInvoicePaySchema = z.object({ paymentMethodId: IdSchema.optional() }).strict();
export type SdkInvoicePay = z.infer<typeof SdkInvoicePaySchema>;

export const SdkInvoicePaymentSchema = z
  .object({
    invoiceId: IdSchema,
    transactionId: IdSchema,
    status: z.enum(['pending', 'requires_action', 'succeeded', 'cancelled']),
    clientSecret: z.string().nullable(),
  })
  .strict();
export type SdkInvoicePayment = z.infer<typeof SdkInvoicePaymentSchema>;
