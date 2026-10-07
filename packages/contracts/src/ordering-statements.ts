/**
 * Reconciling provider-reported ordering claims (TASK-106i · `MON-3`, `RST-3`;
 * feature map §39 "Transaction commissions … food ordering/delivery", the
 * commissions row's "reconciliation"; PRD §12 q882; ADR-167).
 *
 * A provider-reported order credited to a JEIGER referral is recorded as one
 * `order` transaction, **`pending`** (P98a, ADR-132 §4): a claim on the
 * provider's revenue share, nothing collected. The provider is an
 * **integration partner** in the registry (`partners.ordering_provider`), and
 * its **statement** — the orders it accepts owing a commission on and the ones
 * it disputes — is what moves a claim to `succeeded` or `failed`.
 *
 * {@link orderingStatementOutcomeOf} is the whole rule for one line. A claim is
 * **settled once**: an order already reconciled answers `already_reconciled`
 * whatever a later statement says, and the database holds it (one deciding
 * line per order).
 */

import { z } from 'zod';

import { OrderingProviderKeySchema } from './menus.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/** What the provider's statement says about one order. */
export const ORDERING_STATEMENT_VERDICTS = ['accepted', 'rejected'] as const;
export const OrderingStatementVerdictSchema = z.enum(ORDERING_STATEMENT_VERDICTS);
export type OrderingStatementVerdict = z.infer<typeof OrderingStatementVerdictSchema>;

/** Where a recorded claim stands with its provider (`restaurant_orders.reconciliation`). */
export const ORDERING_RECONCILIATIONS = ['unreconciled', 'settled', 'rejected'] as const;
export const OrderingReconciliationSchema = z.enum(ORDERING_RECONCILIATIONS);
export type OrderingReconciliation = z.infer<typeof OrderingReconciliationSchema>;

/**
 * What one statement line did:
 *
 * - `settled` — accepted at the commission JEIGER recorded: the claim is `succeeded`;
 * - `rejected` — the provider disputes it: the claim is `failed`;
 * - `mismatch` — accepted at another commission or currency: left `pending`
 *   for finance, and a later statement may still settle it;
 * - `unknown_order` — no claim recorded for that provider order;
 * - `already_reconciled` — an earlier statement decided it; nothing moves;
 * - `cancelled` — the order was cancelled, so its claim already is.
 */
export const ORDERING_STATEMENT_OUTCOMES = [
  'settled',
  'rejected',
  'mismatch',
  'unknown_order',
  'already_reconciled',
  'cancelled',
] as const;
export const OrderingStatementOutcomeSchema = z.enum(ORDERING_STATEMENT_OUTCOMES);
export type OrderingStatementOutcome = z.infer<typeof OrderingStatementOutcomeSchema>;

/** The outcomes that decide a claim — at most one line per order may carry one. */
export const DECIDING_STATEMENT_OUTCOMES: readonly OrderingStatementOutcome[] = [
  'settled',
  'rejected',
];

/** A recorded claim as the rule reads it. */
export interface ReconcilableOrder {
  readonly status: 'completed' | 'cancelled';
  readonly reconciliation: OrderingReconciliation;
  readonly commissionMinor: number;
  readonly currency: string;
}

/** One line of a statement as the rule reads it. */
export interface StatementLineFacts {
  readonly verdict: OrderingStatementVerdict;
  readonly commissionMinor: number;
  readonly currency: string;
}

/** The outcome of one statement line against the claim it names (`null`: none). */
export function orderingStatementOutcomeOf(
  order: ReconcilableOrder | null,
  line: StatementLineFacts,
): OrderingStatementOutcome {
  if (order === null) return 'unknown_order';
  if (order.reconciliation !== 'unreconciled') return 'already_reconciled';
  if (order.status === 'cancelled') return 'cancelled';
  if (line.verdict === 'rejected') return 'rejected';
  if (line.currency !== order.currency || line.commissionMinor !== order.commissionMinor) {
    return 'mismatch';
  }
  return 'settled';
}

const IsoDateSchema = z.iso.date();

/** Most lines one statement may carry; a longer statement is sent in parts. */
export const MAX_ORDERING_STATEMENT_LINES = 500;

export const OrderingStatementLineInputSchema = z
  .object({
    providerOrderId: z.string().trim().min(1).max(200),
    verdict: OrderingStatementVerdictSchema,
    /** The commission the provider says it owes on the order. */
    commissionMinor: MinorUnitsSchema.min(0),
    currency: CurrencyCodeSchema,
    note: z.string().trim().min(1).max(200).nullable().optional(),
  })
  .strict();
export type OrderingStatementLineInput = z.infer<typeof OrderingStatementLineInputSchema>;

/**
 * A provider's statement as finance records it from what the provider sent.
 * `reference` is the provider's own statement id: one statement per reference.
 */
export const OrderingStatementInputSchema = z
  .object({
    provider: OrderingProviderKeySchema,
    reference: z.string().trim().min(1).max(100),
    periodStart: IsoDateSchema,
    periodEnd: IsoDateSchema,
    lines: z.array(OrderingStatementLineInputSchema).min(1).max(MAX_ORDERING_STATEMENT_LINES),
  })
  .strict()
  .refine((statement) => statement.periodEnd >= statement.periodStart, {
    message: 'A statement period ends on or after it starts.',
    path: ['periodEnd'],
  })
  .refine(
    (statement) =>
      new Set(statement.lines.map((line) => line.providerOrderId)).size === statement.lines.length,
    { message: 'An order appears on a statement once.', path: ['lines'] },
  );
export type OrderingStatementInput = z.infer<typeof OrderingStatementInputSchema>;

export const OrderingStatementLineSchema = z
  .object({
    providerOrderId: z.string(),
    /** The recorded claim, `null` for `unknown_order`. */
    orderId: IdSchema.nullable(),
    verdict: OrderingStatementVerdictSchema,
    outcome: OrderingStatementOutcomeSchema,
    commissionMinor: MinorUnitsSchema.min(0),
    currency: CurrencyCodeSchema,
    /** What JEIGER recorded on the claim, `null` for `unknown_order`. */
    recordedCommissionMinor: MinorUnitsSchema.min(0).nullable(),
    note: z.string().nullable(),
  })
  .strict();
export type OrderingStatementLine = z.infer<typeof OrderingStatementLineSchema>;

const Count = z.int().min(0);
const OutcomeCountsSchema = z
  .object({
    settled: Count,
    rejected: Count,
    mismatch: Count,
    unknown_order: Count,
    already_reconciled: Count,
    cancelled: Count,
  })
  .strict();
export type OrderingStatementCounts = z.infer<typeof OutcomeCountsSchema>;

export const OrderingStatementSummarySchema = z
  .object({
    id: IdSchema,
    provider: OrderingProviderKeySchema,
    /** The integration partner the provider was when the statement was recorded. */
    partnerId: IdSchema,
    reference: z.string(),
    periodStart: IsoDateSchema,
    periodEnd: IsoDateSchema,
    counts: OutcomeCountsSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type OrderingStatementSummary = z.infer<typeof OrderingStatementSummarySchema>;

export const OrderingStatementSchema = OrderingStatementSummarySchema.extend({
  lines: z.array(OrderingStatementLineSchema),
}).strict();
export type OrderingStatement = z.infer<typeof OrderingStatementSchema>;

export const OrderingStatementListSchema = z
  .object({ items: z.array(OrderingStatementSummarySchema), nextAfter: IdSchema.nullable() })
  .strict();
export type OrderingStatementList = z.infer<typeof OrderingStatementListSchema>;

/** Counts of outcomes over lines — the summary's arithmetic. */
export function orderingStatementCountsOf(
  outcomes: readonly OrderingStatementOutcome[],
): OrderingStatementCounts {
  const counts: OrderingStatementCounts = {
    settled: 0,
    rejected: 0,
    mismatch: 0,
    unknown_order: 0,
    already_reconciled: 0,
    cancelled: 0,
  };
  for (const outcome of outcomes) counts[outcome] += 1;
  return counts;
}
