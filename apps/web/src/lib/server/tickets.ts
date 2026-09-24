import 'server-only';

/**
 * Paid tickets, as this app reads them (`RSVP-4`, feature map §14 row 5 and §28
 * row 4; P86c · TASK-086c; ADR-104).
 *
 * ## Why this file and not `events.ts`
 *
 * `events.ts`'s two helpers answer `T | null`, which is right for everything on
 * an event page: a section either has something to show or it does not.
 * Ticketing has a third answer. `event_ticketing` ships **off**, the flag is
 * asked in the buyer's own context, and a country where ticketing has not been
 * switched on is a 409 `ticketing_unavailable` — not "no tiers". So these reads
 * carry `restaurant.ts`'s `Read<T>` and keep the API's own reason, and the page
 * says which of the three it is instead of drawing an empty price list.
 *
 * ## The price list is public and the rest is not
 *
 * `GET …/tickets/tiers` is `@Public()`, for the reason a business listing is:
 * a sign-in wall in front of "what does a ticket cost" is a wall in front of
 * the reason somebody followed the link. Buying, the wallet and the
 * organizer's catalogue all need a session, and the checkout is where the
 * sign-in prompt belongs.
 *
 * ## Nothing here computes money
 *
 * The service fee is `fee_schedule`'s and arrives resolved on the quote
 * (`quoteTicketOrder`'s own note), the discount is `evaluateTicketPromo`'s, and
 * the payout is `ticketOrderProceeds`'. A second arithmetic on this side could
 * only ever disagree with the one that charges.
 */

import {
  TicketOrderSchema,
  TicketPromoSchema,
  TicketSalesSummarySchema,
  TicketTierSchema,
  type TicketOrder,
  type TicketPromo,
  type TicketSalesSummary,
  type TicketTier,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** A read the API refused on the `can()` pipeline or on ticketing's own rule. */
export interface Refused {
  readonly refused: true;
  readonly status: number;
  /** `can()`'s step (`flag`, `geo`, `plan`…) or the module's own reason. */
  readonly reason: string | undefined;
  readonly message: string;
}

export type Read<T> = T | Refused | null;

export function isRefused<T>(value: Read<T>): value is Refused {
  return typeof value === 'object' && value !== null && 'refused' in value;
}

/**
 * Parse a payload, or throw naming the **route**.
 *
 * Never the path: an order id in a log line is a row somebody would rather
 * not have named there.
 */
function parse<T>(route: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

function refusalOf(error: ApiError): Refused {
  return {
    refused: true,
    status: error.status,
    reason: error.denyReason,
    message: error.envelope.message,
  };
}

/**
 * The one place a status becomes an answer.
 *
 * **404 is `null`, and it carries no reason** — the module's 404s throw a bare
 * `NotFoundException`, so there is no `details` object on one and a client that
 * branched on `details.reason` for a missing tier would branch on `undefined`.
 */
function answerOf<T>(error: unknown): Read<T> {
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 404 || error.status === 400) return null;
  if ([403, 409, 503].includes(error.status)) return refusalOf(error);
  throw error;
}

/** No session at all: the price list a visitor may see. */
async function readPublic<T>(route: string, path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  try {
    return parse(
      route,
      schema,
      await apiFetch<unknown>({ path, forward: await forwardedFromHeaders() }),
    );
  } catch (error) {
    return answerOf<T>(error);
  }
}

/** A read of this account's own rows, or of an event it organizes. */
async function readMine<T>(route: string, path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    return parse(
      route,
      schema,
      await apiFetch<unknown>({ path, accessToken: token, forward: await forwardedFromHeaders() }),
    );
  } catch (error) {
    return answerOf<T>(error);
  }
}

const ticketsPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}/tickets`;

const TierListSchema = z.array(TicketTierSchema);
const PromoListSchema = z.array(TicketPromoSchema);
const OrderListSchema = z.array(TicketOrderSchema);

/* --------------------------------------------------------------- the buyer */

/**
 * What is on sale, as anybody may see it.
 *
 * Drafts are not in it — the API filters them — so a tier an organizer is
 * still writing never appears on the Buy page, and the page does not have to
 * know what `draft` means.
 */
export async function ticketTiers(eventId: string): Promise<Read<readonly TicketTier[]>> {
  return readPublic(
    'GET /events/:id/tickets/tiers',
    `${ticketsPath(eventId)}/tiers`,
    TierListSchema,
  );
}

/** `GET /me/tickets` — the wallet. Orders, not tickets (ADR-104 §1). */
export async function myTicketOrders(): Promise<Read<readonly TicketOrder[]>> {
  return readMine('GET /me/tickets', '/me/tickets', OrderListSchema);
}

/**
 * One of this account's orders.
 *
 * The API **settles a pending payment on the way** (ADR-104 §5), so opening
 * this page is one of the three doors that finishes a checkout Stripe has
 * already taken — which is why the wallet is worth reading after paying and
 * why nothing here polls.
 */
export async function myTicketOrder(orderId: string): Promise<Read<TicketOrder>> {
  return readMine(
    'GET /me/tickets/:orderId',
    `/me/tickets/${encodeURIComponent(orderId)}`,
    TicketOrderSchema,
  );
}

/* ----------------------------------------------------------- the organizer */

/** §28 row 4's ticket half. Editor only — everybody else is a 404, so `null`. */
export async function ticketSales(eventId: string): Promise<Read<TicketSalesSummary>> {
  return readMine(
    'GET /events/:id/tickets/sales',
    `${ticketsPath(eventId)}/sales`,
    TicketSalesSummarySchema,
  );
}

/** The organizer's own list, drafts included. */
export async function manageTicketTiers(eventId: string): Promise<Read<readonly TicketTier[]>> {
  return readMine(
    'GET /events/:id/tickets/manage/tiers',
    `${ticketsPath(eventId)}/manage/tiers`,
    TierListSchema,
  );
}

export async function manageTicketPromos(eventId: string): Promise<Read<readonly TicketPromo[]>> {
  return readMine(
    'GET /events/:id/tickets/manage/promo-codes',
    `${ticketsPath(eventId)}/manage/promo-codes`,
    PromoListSchema,
  );
}
