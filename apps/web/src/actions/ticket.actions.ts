'use server';

/**
 * Buying a ticket, and the organizer's catalogue — feature map §14 row 5 (P86c
 * · TASK-086c; `RSVP-4`; ADR-104).
 *
 * | Action | API route | Gate on the API |
 * |---|---|---|
 * | `quoteTickets` | `POST /events/:id/tickets/quote` | none (waived `universal`); the flag, in the buyer's context |
 * | `buyTickets` | `POST /events/:id/tickets/orders` | none; **`Idempotency-Key`** |
 * | `refundTicketOrder` | `POST …/orders/:orderId/refund` | editor; audited |
 * | `saveTicketTier` / `deleteTicketTier` | `POST`/`PUT`/`DELETE …/manage/tiers` | `@Requires('event.ticketing')` |
 * | `saveTicketPromo` / `deleteTicketPromo` | `…/manage/promo-codes` | `@Requires('event.ticketing')` |
 *
 * ## The buyer's half carries no capability and the organizer's does
 *
 * §29 sells **ticketing**, which is a thing an organizer buys; buying a ticket
 * is not a tier of anything, so a feature key on the checkout would refuse
 * *every* buyer at `can()`'s `plan` step (PRD §12 q543). The checkout is
 * waived `universal` and `TicketCheckoutService` asks the `event_ticketing`
 * flag in the buyer's own context instead — which is what makes switching
 * ticketing off in one country stop sales there.
 *
 * ## One key per decision
 *
 * `POST …/tickets/orders` requires an `Idempotency-Key`, and it is minted
 * **when the person commits** and reused on a retry of the same basket (the
 * P56 rule, and `gift-checkout.tsx`'s arrangement): minted inside this action
 * it would be the same as having none, because every double-click would send a
 * new one and buy a second set of seats.
 *
 * ## Nothing here computes money
 *
 * The quote is the API's — `quoteTicketOrder` over `ticketPriceAt` and
 * `evaluateTicketPromo`, with the service fee resolved from `fee_schedule`.
 * This app renders it. A **bad promo code is not a refusal**: it rides the
 * quote as `promoRejection` and the buyer pays full price, because a checkout
 * that 409s over a typo loses a sale (ADR-104 §4).
 */

import { revalidatePath } from 'next/cache';
import {
  IdSchema,
  TicketCheckoutResultSchema,
  TicketOrderInputSchema,
  TicketOrderSchema,
  TicketPromoInputSchema,
  TicketPromoSchema,
  TicketQuoteSchema,
  TicketTierInputSchema,
  TicketTierSchema,
  type TicketCheckoutResult,
  type TicketOrder,
  type TicketPromo,
  type TicketQuote,
  type TicketTier,
} from '@jeiger/contracts';

import { TICKET_PROMO_SENTENCES, TICKET_TIER_SENTENCES } from '@/lib/event-form-sentences';
import {
  failure,
  fromZod,
  fromZodWorded,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';
import { eventHref } from '@/lib/event-form';
import { manageTicketsHref, WALLET_PATH } from '@/lib/ticket-view';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

/* ----------------------------------------------------------------- helpers */

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to buy a ticket.', { code: 'unauthenticated' });
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

function idOf(form: FormData, name: string): string | null {
  const parsed = IdSchema.safeParse(field(form, name));
  return parsed.success ? parsed.data : null;
}

/** The module's reason whatever the status — `attendance.actions.ts`'s note. */
function refusalFrom(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  return failure(error.envelope.message || fallback, {
    fieldErrors: error.fieldErrors,
    code: error.denyReason ?? error.code,
  });
}

function apiTicketsPath(eventId: string): string {
  return `/events/${encodeURIComponent(eventId)}/tickets`;
}

/**
 * The basket, off the form.
 *
 * One `quantity` field per tier, named `qty:<tierId>`; a zero or an empty box
 * is a tier the buyer did not take, and is left out rather than sent as a line
 * of nought — `TicketOrderLineInputSchema` takes `quantity ≥ 1`, and a line of
 * nought would be a 400 on a basket the page thinks is fine.
 */
function basketOf(form: FormData): { readonly tierId: string; readonly quantity: number }[] {
  const lines: { tierId: string; quantity: number }[] = [];
  for (const [name, value] of form.entries()) {
    if (!name.startsWith('qty:') || typeof value !== 'string') continue;
    const tierId = name.slice('qty:'.length);
    if (!IdSchema.safeParse(tierId).success) continue;
    const quantity = Number(value);
    if (!Number.isInteger(quantity) || quantity <= 0) continue;
    lines.push({ tierId, quantity });
  }
  return lines;
}

/* ------------------------------------------------------------------ the buyer */

/** What this basket costs, promo code included. Writes nothing and holds nothing. */
export async function quoteTickets(
  _previous: ActionResult<TicketQuote> | undefined,
  form: FormData,
): Promise<ActionResult<TicketQuote>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  const parsed = TicketOrderInputSchema.safeParse({
    lines: basketOf(form),
    promoCode: field(form, 'promoCode') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'Choose at least one ticket.');

  try {
    return success(
      TicketQuoteSchema.parse(
        await apiFetch<unknown>({
          forward: await forwardedFromHeaders(),
          method: 'POST',
          path: `${apiTicketsPath(eventId)}/quote`,
          body: parsed.data,
          accessToken: guarded.token,
        }),
      ),
    );
  } catch (error) {
    return refusalFrom(error, 'That basket could not be priced.');
  }
}

/**
 * Take the order and hold its places (`POST …/tickets/orders`).
 *
 * Answers the order plus a Stripe client secret, which the browser confirms in
 * Stripe's own iframe — the card never touches this origin. The order holds
 * its seats for `ticket.checkout_hold_minutes` and the hold **expires by being
 * read**, so nothing here has to release one.
 */
export async function buyTickets(
  _previous: ActionResult<TicketCheckoutResult> | undefined,
  form: FormData,
): Promise<ActionResult<TicketCheckoutResult>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });

  const idempotencyKey = field(form, 'idempotencyKey');
  if (idempotencyKey === undefined) {
    return failure('That purchase could not be started. Try again.');
  }

  const parsed = TicketOrderInputSchema.safeParse({
    lines: basketOf(form),
    promoCode: field(form, 'promoCode') ?? null,
  });
  if (!parsed.success) return fromZod(parsed.error, 'Choose at least one ticket.');

  try {
    const result = TicketCheckoutResultSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `${apiTicketsPath(eventId)}/orders`,
        body: parsed.data,
        accessToken: guarded.token,
        idempotencyKey,
      }),
    );
    revalidatePath(WALLET_PATH);
    revalidatePath(eventHref(eventId));
    return success(result);
  } catch (error) {
    return refusalFrom(error, 'That order could not be taken.');
  }
}

/* -------------------------------------------------------------- the organizer */

/** Refund an order (`POST …/orders/:orderId/refund`). Audited on the API. */
export async function refundTicketOrder(
  _previous: ActionResult<TicketOrder> | undefined,
  form: FormData,
): Promise<ActionResult<TicketOrder>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  const orderId = idOf(form, 'orderId');
  if (eventId === null || orderId === null) {
    return failure('That order could not be found.', { code: 'not_found' });
  }

  // An empty body takes the API's own default reason (`organizer_refund`),
  // which is what an organizer pressing Refund with nothing typed means.
  const reason = field(form, 'reason');
  const body = reason === undefined ? {} : { reason };

  try {
    const order = TicketOrderSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `${apiTicketsPath(eventId)}/orders/${encodeURIComponent(orderId)}/refund`,
        body,
        accessToken: guarded.token,
      }),
    );
    revalidatePath(`${eventHref(eventId)}/money`);
    return success(order);
  } catch (error) {
    return refusalFrom(error, 'That order could not be refunded.');
  }
}

/**
 * Create or update a tier.
 *
 * The whole tier goes back on every save, because `PUT …/tiers/:id` takes a
 * `TicketTierInput` and not a patch — and a tier **with sales cannot be
 * repriced** (`tier_has_sales`), which is the API's refusal and is shown
 * rather than predicted: what counts as a sale is a sum under its row lock.
 */
export async function saveTicketTier(
  _previous: ActionResult<TicketTier> | undefined,
  form: FormData,
): Promise<ActionResult<TicketTier>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });
  const tierId = idOf(form, 'tierId');

  const parsed = TicketTierInputSchema.safeParse({
    name: field(form, 'name') ?? '',
    description: field(form, 'description') ?? null,
    priceMinor: minorOf(form, 'price'),
    earlyBirdPriceMinor:
      field(form, 'earlyBirdPrice') === undefined ? null : minorOf(form, 'earlyBirdPrice'),
    earlyBirdUntil: isoOf(form, 'earlyBirdUntil'),
    quantity: field(form, 'quantity') === undefined ? null : Number(field(form, 'quantity')),
    maxPerOrder: Number(field(form, 'maxPerOrder') ?? '10'),
    salesStartAt: isoOf(form, 'salesStartAt'),
    salesEndAt: isoOf(form, 'salesEndAt'),
    position: Number(field(form, 'position') ?? '0'),
    status: field(form, 'status') ?? 'draft',
  });
  if (!parsed.success)
    return fromZodWorded(parsed.error, 'That tier could not be saved.', TICKET_TIER_SENTENCES);

  try {
    const tier = TicketTierSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: tierId === null ? 'POST' : 'PUT',
        path:
          tierId === null
            ? `${apiTicketsPath(eventId)}/manage/tiers`
            : `${apiTicketsPath(eventId)}/manage/tiers/${encodeURIComponent(tierId)}`,
        body: parsed.data,
        accessToken: guarded.token,
      }),
    );
    revalidatePath(manageTicketsHref(eventId));
    revalidatePath(eventHref(eventId));
    return success(tier);
  } catch (error) {
    return refusalFrom(error, 'That tier could not be saved.');
  }
}

export async function deleteTicketTier(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  const tierId = idOf(form, 'tierId');
  if (eventId === null || tierId === null) {
    return failure('That tier could not be found.', { code: 'not_found' });
  }
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `${apiTicketsPath(eventId)}/manage/tiers/${encodeURIComponent(tierId)}`,
      accessToken: guarded.token,
    });
    revalidatePath(manageTicketsHref(eventId));
    return success(null);
  } catch (error) {
    return refusalFrom(error, 'That tier could not be removed.');
  }
}

/** Create or update a promo code. The code itself cannot change on an update. */
export async function saveTicketPromo(
  _previous: ActionResult<TicketPromo> | undefined,
  form: FormData,
): Promise<ActionResult<TicketPromo>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  if (eventId === null) return failure('That event could not be found.', { code: 'not_found' });
  const promoId = idOf(form, 'promoId');

  const kind = field(form, 'kind') ?? 'pct';
  const parsed = TicketPromoInputSchema.safeParse({
    code: field(form, 'code') ?? '',
    kind,
    // A percentage is basis points and a fixed amount is minor units; both are
    // integers, and both are the same `value` column (`applyCoupon`'s shape).
    value:
      kind === 'pct'
        ? Math.round(Number(field(form, 'value') ?? '0') * 100)
        : minorOf(form, 'value'),
    maxRedemptions:
      field(form, 'maxRedemptions') === undefined ? null : Number(field(form, 'maxRedemptions')),
    maxPerUser: Number(field(form, 'maxPerUser') ?? '1'),
    startsAt: isoOf(form, 'startsAt'),
    expiresAt: isoOf(form, 'expiresAt'),
    tierIds: form
      .getAll('tierId')
      .filter((value): value is string => typeof value === 'string')
      .filter((value) => IdSchema.safeParse(value).success),
    active: field(form, 'active') === 'true',
  });
  if (!parsed.success)
    return fromZodWorded(parsed.error, 'That code could not be saved.', TICKET_PROMO_SENTENCES);

  try {
    const promo = TicketPromoSchema.parse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        method: promoId === null ? 'POST' : 'PUT',
        path:
          promoId === null
            ? `${apiTicketsPath(eventId)}/manage/promo-codes`
            : `${apiTicketsPath(eventId)}/manage/promo-codes/${encodeURIComponent(promoId)}`,
        body: parsed.data,
        accessToken: guarded.token,
      }),
    );
    revalidatePath(manageTicketsHref(eventId));
    return success(promo);
  } catch (error) {
    return refusalFrom(error, 'That code could not be saved.');
  }
}

export async function deleteTicketPromo(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;
  const eventId = idOf(form, 'eventId');
  const promoId = idOf(form, 'promoId');
  if (eventId === null || promoId === null) {
    return failure('That code could not be found.', { code: 'not_found' });
  }
  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `${apiTicketsPath(eventId)}/manage/promo-codes/${encodeURIComponent(promoId)}`,
      accessToken: guarded.token,
    });
    revalidatePath(manageTicketsHref(eventId));
    return success(null);
  } catch (error) {
    return refusalFrom(error, 'That code could not be removed.');
  }
}

/* ------------------------------------------------------------------- fields */

/**
 * A price typed in major units, as the integer minor units money is kept in.
 *
 * `parseMajorToMinor` is `event-form.ts`'s, and it is not reused here because
 * that module pulls in the whole event form; the arithmetic is two decimal
 * places, and an amount that is not a number comes back as `NaN`, which
 * `MinorUnitsSchema` refuses with a field error rather than storing a zero.
 */
function minorOf(form: FormData, name: string): number {
  const raw = form.get(name);
  if (typeof raw !== 'string' || raw.trim().length === 0) return Number.NaN;
  return Math.round(Number(raw.trim()) * 100);
}

/** A `datetime-local` box as an instant, or `null` for an empty one. */
function isoOf(form: FormData, name: string): string | null {
  const raw = form.get(name);
  if (typeof raw !== 'string' || raw.trim().length === 0) return null;
  const at = new Date(raw.trim());
  return Number.isNaN(at.getTime()) ? raw.trim() : at.toISOString();
}
