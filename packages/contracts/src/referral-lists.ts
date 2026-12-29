/**
 * A listing's referrals and reported orders, as lists (TASK-339 · `MON-6`).
 *
 * Three things JEIGER already stores about a listing's hand-offs, read newest
 * first:
 *
 * - **ordering referrals** — one row per Order tap (`restaurant_order_referrals`);
 * - **reported orders** — an order a provider reported from a referral
 *   (`restaurant_orders`), with where its claim stands;
 * - **booking click-outs** — one row per followed booking link (`outbound_clicks`).
 *
 * **None of them names anybody.** No row stores an account, an address or a
 * device, so no list here has a field for one, and the schemas are `.strict()`
 * so one cannot be added by accident.
 *
 * Two audiences, two shapes. A business reads its own rows and what an order
 * was worth; it does not read the commission, which is what the provider owes
 * JEIGER under JEIGER's own terms with that provider. An administrator reads
 * every listing's rows, the commission and the two stored states.
 */

import { z } from 'zod';

import { OutboundClickKindSchema, OutboundClickSurfaceSchema } from './click-outs.js';
import {
  OrderEventStatusSchema,
  OrderReferralSurfaceSchema,
  OrderingModeSchema,
  type OrderEventStatus,
} from './menus.js';
import {
  OrderingReconciliationSchema,
  type OrderingReconciliation,
} from './ordering-statements.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema } from './primitives.js';

/** How many rows a list answers when the caller names no `limit`, and the most it will. */
export const REFERRAL_LIST_DEFAULT_LIMIT = 50;
export const REFERRAL_LIST_MAX_LIMIT = 100;

/**
 * Where a reported order's claim stands, in the words a screen uses:
 *
 * - `pending` — reported by the provider, not yet on one of its statements;
 * - `approved` — a statement accepted it at the recorded commission;
 * - `rejected` — a statement disputed it;
 * - `reversed` — the provider cancelled the order, whatever a statement said.
 */
export const REPORTED_ORDER_STANDINGS = ['pending', 'approved', 'rejected', 'reversed'] as const;
export const ReportedOrderStandingSchema = z.enum(REPORTED_ORDER_STANDINGS);
export type ReportedOrderStanding = z.infer<typeof ReportedOrderStandingSchema>;

/** One rule for every surface: a cancellation wins, then the statement's decision. */
export function reportedOrderStanding(
  status: OrderEventStatus,
  reconciliation: OrderingReconciliation,
): ReportedOrderStanding {
  if (status === 'cancelled') return 'reversed';
  if (reconciliation === 'settled') return 'approved';
  if (reconciliation === 'rejected') return 'rejected';
  return 'pending';
}

/* ------------------------------------------------------------ the business */

/** One Order tap. `reported` says whether a provider has reported an order from it. */
export const OrderingReferralItemSchema = z
  .object({
    id: IdSchema,
    provider: z.string(),
    mode: OrderingModeSchema,
    surface: OrderReferralSurfaceSchema,
    createdAt: IsoDateTimeSchema,
    reported: z.boolean(),
  })
  .strict();
export type OrderingReferralItem = z.infer<typeof OrderingReferralItemSchema>;

/** `GET /businesses/:id/ordering/referrals` — newest first; `total` counts every row. */
export const OrderingReferralListSchema = z
  .object({ items: z.array(OrderingReferralItemSchema), total: z.int().min(0) })
  .strict();
export type OrderingReferralList = z.infer<typeof OrderingReferralListSchema>;

/** One order a provider reported from a referral, as its restaurant reads it. */
export const ReportedOrderItemSchema = z
  .object({
    id: IdSchema,
    provider: z.string(),
    /** The provider's own id for the order, as the restaurant sees it there. */
    providerOrderId: z.string(),
    mode: OrderingModeSchema,
    surface: OrderReferralSurfaceSchema,
    subtotalMinor: z.int().min(0),
    currency: CurrencyCodeSchema,
    standing: ReportedOrderStandingSchema,
    completedAt: IsoDateTimeSchema,
    cancelledAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type ReportedOrderItem = z.infer<typeof ReportedOrderItemSchema>;

/** `GET /businesses/:id/ordering/orders` — newest first; `total` counts every row. */
export const ReportedOrderListSchema = z
  .object({ items: z.array(ReportedOrderItemSchema), total: z.int().min(0) })
  .strict();
export type ReportedOrderList = z.infer<typeof ReportedOrderListSchema>;

/** One followed booking link: which kind, from where, when. */
export const ClickOutItemSchema = z
  .object({
    id: IdSchema,
    kind: OutboundClickKindSchema,
    surface: OutboundClickSurfaceSchema,
    createdAt: IsoDateTimeSchema,
  })
  .strict();
export type ClickOutItem = z.infer<typeof ClickOutItemSchema>;

/** `GET /businesses/:id/click-outs` — newest first; `total` counts every row. */
export const ClickOutListSchema = z
  .object({ items: z.array(ClickOutItemSchema), total: z.int().min(0) })
  .strict();
export type ClickOutList = z.infer<typeof ClickOutListSchema>;

/* ------------------------------------------------------- the administrator */

export const AdminOrderingReferralItemSchema = OrderingReferralItemSchema.extend({
  businessId: IdSchema,
}).strict();
export type AdminOrderingReferralItem = z.infer<typeof AdminOrderingReferralItemSchema>;

/** `GET /admin/ordering-referrals` */
export const AdminOrderingReferralListSchema = z
  .object({ items: z.array(AdminOrderingReferralItemSchema), total: z.int().min(0) })
  .strict();
export type AdminOrderingReferralList = z.infer<typeof AdminOrderingReferralListSchema>;

/** A reported order with what the business list leaves out: the claim itself. */
export const AdminReportedOrderItemSchema = ReportedOrderItemSchema.extend({
  businessId: IdSchema,
  referralId: IdSchema,
  commissionMinor: z.int().min(0),
  status: OrderEventStatusSchema,
  reconciliation: OrderingReconciliationSchema,
}).strict();
export type AdminReportedOrderItem = z.infer<typeof AdminReportedOrderItemSchema>;

/** `GET /admin/ordering-referrals/orders` */
export const AdminReportedOrderListSchema = z
  .object({ items: z.array(AdminReportedOrderItemSchema), total: z.int().min(0) })
  .strict();
export type AdminReportedOrderList = z.infer<typeof AdminReportedOrderListSchema>;

export const AdminClickOutItemSchema = ClickOutItemSchema.extend({ businessId: IdSchema }).strict();
export type AdminClickOutItem = z.infer<typeof AdminClickOutItemSchema>;

/** `GET /admin/click-outs` */
export const AdminClickOutListSchema = z
  .object({ items: z.array(AdminClickOutItemSchema), total: z.int().min(0) })
  .strict();
export type AdminClickOutList = z.infer<typeof AdminClickOutListSchema>;
