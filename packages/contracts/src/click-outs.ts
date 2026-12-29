/**
 * Tracked click-outs (TASK-339 · `MON-6`, PRD §12 q1519).
 *
 * When a visitor follows a listing's **booking** link to somebody else's site
 * — an appointment page, a venue's own booking site — JEIGER records that a
 * click-out happened: which listing, which kind of link, when. **Never who**:
 * no account, no address, no device (the ordering referral's rule, q887).
 *
 * The record never carries the destination and the API never redirects. The
 * link the visitor follows is the one the listing's own read already gave the
 * page, so recording cannot become an open redirect, and a recording that
 * fails cannot keep the visitor from the link.
 *
 * Ordering links are not here: an Order tap already writes
 * `restaurant_order_referrals`, which is also what a partner's reported order
 * is attributed to.
 */

import { z } from 'zod';

import { IsoDateSchema } from './analytics.js';
import { IdSchema } from './primitives.js';

export const OUTBOUND_CLICK_KINDS = ['appointment_booking', 'venue_booking'] as const;
export const OutboundClickKindSchema = z.enum(OUTBOUND_CLICK_KINDS);
export type OutboundClickKind = z.infer<typeof OutboundClickKindSchema>;

export const OUTBOUND_CLICK_SURFACES = ['web', 'phone'] as const;
export const OutboundClickSurfaceSchema = z.enum(OUTBOUND_CLICK_SURFACES);
export type OutboundClickSurface = z.infer<typeof OutboundClickSurfaceSchema>;

/**
 * `POST /businesses/:id/click-outs`. `token` is a random id the page makes for
 * one link on one page view: a double tap, or a retry, records one click.
 */
export const ClickOutWriteSchema = z
  .object({
    kind: OutboundClickKindSchema,
    surface: OutboundClickSurfaceSchema,
    token: IdSchema,
  })
  .strict();
export type ClickOutWrite = z.infer<typeof ClickOutWriteSchema>;

/** The longest range a summary covers, in days. */
export const CLICK_OUT_SUMMARY_MAX_DAYS = 366;

export const ClickOutSummarySchema = z
  .object({
    from: IsoDateSchema,
    to: IsoDateSchema,
    /** One row per kind that had a click in the range. */
    kinds: z.array(z.object({ kind: OutboundClickKindSchema, clicks: z.int().min(0) }).strict()),
    /** One row per UTC day that had a click, oldest first. */
    days: z.array(z.object({ date: IsoDateSchema, clicks: z.int().min(0) }).strict()),
    total: z.int().min(0),
  })
  .strict();
export type ClickOutSummary = z.infer<typeof ClickOutSummarySchema>;

/** `?days=` on a summary: a whole number of days up to the maximum, 30 when absent or unreadable. */
export function clickOutRangeDays(raw: unknown): number {
  const days = typeof raw === 'string' && /^\d{1,3}$/u.test(raw) ? Number(raw) : Number.NaN;
  return Number.isInteger(days) && days >= 1 && days <= CLICK_OUT_SUMMARY_MAX_DAYS ? days : 30;
}

/** The UTC range `[from, until)` of the last `days` days ending today, with its first and last dates. */
export function clickOutRange(
  days: number,
  now: Date,
): { from: string; to: string; start: Date; until: Date } {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const start = new Date(today - (days - 1) * 86_400_000);
  const until = new Date(today + 86_400_000);
  return {
    from: start.toISOString().slice(0, 10),
    to: new Date(today).toISOString().slice(0, 10),
    start,
    until,
  };
}
