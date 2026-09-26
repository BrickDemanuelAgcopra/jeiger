/**
 * TASK-092g · `MON-2`, `PLAN-2` — feature map §39's value drivers.
 *
 * Three rows of §39 whose Super Admin column the platform had half-built:
 *
 * - **"Pay-to-remove-ads conversion"** — P79 already refused to serve an
 *   `ads.free` holder; what was missing is "conversion analytics (ad impression
 *   → upgrade)". A serve mints a prompt id (`ad-tracking.ts`), a checkout
 *   carries it, and the report below divides the upgrades a placement's
 *   prompts brought by the impressions it served.
 * - **"Premium value drivers … support-tier routing (priority queue SLA),
 *   early-access flags"** — `support.priority` was a catalogued perk nothing
 *   read. A support request freezes its tier when it is filed, and the queue is
 *   ordered by {@link compareSupportQueue}. Early access is the `early_access`
 *   feature key and a flag targeting dimension (`flags.ts`).
 * - **"Visibility boosts … Boost SKUs, duration/multiplier, regional pricing"**
 *   — a Spotlight pack may carry its own boost terms (`wallet.ts`
 *   `ConsumableBoostSchema`); regional prices were already the SKU's.
 */

import { z } from 'zod';

import { AD_PLACEMENTS } from './ads.js';
import { CurrencyCodeSchema, IdSchema, IsoDateTimeSchema, MinorUnitsSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Pay-to-remove-ads conversion
 * ---------------------------------------------------------------------------
 */

/**
 * Upgrades per impression, or `null` when nothing was served — an unmeasured
 * rate is blank, never zero (P85e).
 */
export function adFreeConversionRate(conversions: number, impressions: number): number | null {
  if (impressions <= 0) return null;
  return conversions / impressions;
}

const AdPlacementOrUnknownSchema = z.union([z.enum(AD_PLACEMENTS), z.literal('unknown')]);

export const AdFreeConversionRowSchema = z
  .object({
    /** `unknown` — a conversion whose placement is no longer a catalogued one. */
    placement: AdPlacementOrUnknownSchema,
    /** Impressions served on the placement in the window (campaign-local days, P89 q709). */
    impressions: z.int().nonnegative(),
    /** Subscriptions and lifetime purchases the placement's prompts brought. */
    conversions: z.int().nonnegative(),
    rate: z.number().nonnegative().nullable(),
    /** What those upgrades' first charges collected, per currency. */
    revenue: z.array(z.object({ currency: CurrencyCodeSchema, amount: MinorUnitsSchema }).strict()),
  })
  .strict();
export type AdFreeConversionRow = z.infer<typeof AdFreeConversionRowSchema>;

/** `GET /admin/finance/ad-free-conversions`. */
export const AdFreeConversionReportSchema = z
  .object({
    from: IsoDateTimeSchema,
    to: IsoDateTimeSchema,
    placements: z.array(AdFreeConversionRowSchema),
    totals: z
      .object({
        impressions: z.int().nonnegative(),
        conversions: z.int().nonnegative(),
        rate: z.number().nonnegative().nullable(),
      })
      .strict(),
  })
  .strict();
export type AdFreeConversionReport = z.infer<typeof AdFreeConversionReportSchema>;

/*
 * ---------------------------------------------------------------------------
 * Support requests and the priority tier
 * ---------------------------------------------------------------------------
 */

/** Which queue a request is in. Decided by `support.priority` when it is filed, then frozen. */
export const SUPPORT_TIERS = ['priority', 'standard'] as const;
export const SupportTierSchema = z.enum(SUPPORT_TIERS);
export type SupportTier = z.infer<typeof SupportTierSchema>;

export const SUPPORT_REQUEST_STATUSES = ['open', 'in_progress', 'closed'] as const;
export const SupportRequestStatusSchema = z.enum(SUPPORT_REQUEST_STATUSES);
export type SupportRequestStatus = z.infer<typeof SupportRequestStatusSchema>;

/** Every move an agent may make. A closed request is re-filed, never re-opened. */
export const SUPPORT_REQUEST_TRANSITIONS: Readonly<
  Record<SupportRequestStatus, readonly SupportRequestStatus[]>
> = {
  open: ['in_progress', 'closed'],
  in_progress: ['open', 'closed'],
  closed: [],
};

export function supportTransitionAllowed(
  from: SupportRequestStatus,
  to: SupportRequestStatus,
): boolean {
  return SUPPORT_REQUEST_TRANSITIONS[from].includes(to);
}

/** `support.response_sla_hours`: hours to a first answer per tier; `null` promises nothing. */
export const SupportSlaSchema = z
  .object({
    priority: z.int().min(1).max(720).nullable(),
    standard: z.int().min(1).max(720).nullable(),
  })
  .strict();
export type SupportSla = z.infer<typeof SupportSlaSchema>;

/** When a request filed at `createdAt` is due, or `null` when its tier has no SLA. */
export function supportDueAt(createdAt: Date, tier: SupportTier, sla: SupportSla): Date | null {
  const hours = sla[tier];
  return hours === null ? null : new Date(createdAt.getTime() + hours * 3_600_000);
}

export interface SupportQueueEntry {
  readonly id: string;
  readonly tier: SupportTier;
  readonly dueAt: Date | null;
  readonly createdAt: Date;
}

/**
 * The queue's order — "a priority-tier request is routed ahead": the priority
 * tier first, then the earliest deadline (none last), then the oldest, then the
 * id. A total order, so two readers never disagree about who is next.
 */
export function compareSupportQueue(a: SupportQueueEntry, b: SupportQueueEntry): number {
  const tier = SUPPORT_TIERS.indexOf(a.tier) - SUPPORT_TIERS.indexOf(b.tier);
  if (tier !== 0) return tier;
  const aDue = a.dueAt?.getTime() ?? Number.POSITIVE_INFINITY;
  const bDue = b.dueAt?.getTime() ?? Number.POSITIVE_INFINITY;
  if (aDue !== bDue) return aDue < bDue ? -1 : 1;
  const created = a.createdAt.getTime() - b.createdAt.getTime();
  if (created !== 0) return created;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** `POST /me/support-requests`. Words only — an agent opens the account from the console. */
export const CreateSupportRequestSchema = z
  .object({
    subject: z.string().trim().min(3).max(200),
    body: z.string().trim().min(10).max(5_000),
  })
  .strict();
export type CreateSupportRequest = z.infer<typeof CreateSupportRequestSchema>;

export const SupportRequestSchema = z
  .object({
    id: IdSchema,
    subject: z.string(),
    body: z.string(),
    tier: SupportTierSchema,
    status: SupportRequestStatusSchema,
    dueAt: IsoDateTimeSchema.nullable(),
    createdAt: IsoDateTimeSchema,
    updatedAt: IsoDateTimeSchema,
    closedAt: IsoDateTimeSchema.nullable(),
  })
  .strict();
export type SupportRequest = z.infer<typeof SupportRequestSchema>;

export const SupportRequestListSchema = z.object({ items: z.array(SupportRequestSchema) }).strict();
export type SupportRequestList = z.infer<typeof SupportRequestListSchema>;

/** One queue row as an agent sees it: the request and whose it is. */
export const AdminSupportRequestSchema = SupportRequestSchema.extend({
  userId: IdSchema,
  /** Past its deadline at the server's `now` and still not closed. */
  overdue: z.boolean(),
}).strict();
export type AdminSupportRequest = z.infer<typeof AdminSupportRequestSchema>;

/** `GET /admin/support/requests` — in {@link compareSupportQueue} order. */
export const AdminSupportQueueSchema = z
  .object({
    now: IsoDateTimeSchema,
    items: z.array(AdminSupportRequestSchema),
    total: z.int().nonnegative(),
  })
  .strict();
export type AdminSupportQueue = z.infer<typeof AdminSupportQueueSchema>;

/** `POST /admin/support/requests/:id/status`. */
export const AdminSupportStatusSchema = z
  .object({ status: SupportRequestStatusSchema, note: z.string().trim().max(1_000).nullish() })
  .strict();
export type AdminSupportStatus = z.infer<typeof AdminSupportStatusSchema>;
