/**
 * The queue, the code and paid tickets, on the phone (P86c · TASK-086c;
 * `RSVP-2`, `RSVP-3`, `RSVP-4`; feature map §14, Consumer column).
 *
 * The same endpoints `apps/web` calls with the same bodies, read off
 * `modules/rsvp/waitlist.controller.ts`, `rsvp.controller.ts` and
 * `tickets.controller.ts` rather than from memory.
 *
 * ## `events.ts`'s two rules, and a third
 *
 * **Every response is parsed, never cast**, and **a 404 is an answer** — see
 * that module's header. The third is ticketing's: `event_ticketing` ships off
 * and the flag is asked in the buyer's own context, so "tickets are not on
 * sale in your country" is a **409 carrying its own reason**, not an empty
 * list. Those reads therefore answer `Read<T>` (`refusal.ts`'s), and the
 * screen shows the step instead of drawing an empty price list.
 *
 * ## The organizer's consoles are not here
 *
 * The line, the door list and the ticket catalogue are `apps/web`'s
 * (`/events/:id/queue`, `/door`, `/tickets`): each is a multi-column table
 * with a row of controls per row, and §14's Business/Organizer column is a
 * dashboard column. What the phone has is everything in §14's **Consumer**
 * column — join, your place, the code, buy and the wallet.
 */

import {
  AttendanceHistorySchema,
  AttendeeQrSchema,
  EventWaitlistEntryViewSchema,
  TicketOrderSchema,
  TicketQuoteSchema,
  TicketTierSchema,
  type AttendanceHistory,
  type AttendeeQr,
  type EventWaitlistEntryView,
  type TicketOrder,
  type TicketOrderInput,
  type TicketQuote,
  type TicketTier,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, api, apiVoid, query } from './client';
import { isRefused, type Read } from './refusal';

const eventPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}`;

/** A read whose "no" is a missing section. Only 404 — `events.ts`'s `optional`. */
async function optional<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/**
 * A read whose refusal is a **sentence rather than a missing section**.
 *
 * 403/409/503 keep the step (`flag`, `plan`, `ticketing_unavailable`…), which
 * is the whole point: an event whose country has ticketing switched off must
 * not look like an event with nothing on sale.
 */
async function refusable<T>(read: () => Promise<T>): Promise<Read<T>> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || error.status === 400) return null;
    if ([403, 409, 503].includes(error.status)) {
      return {
        refused: true,
        status: error.status,
        reason: error.denyReason,
        message: error.message,
      };
    }
    throw error;
  }
}

/* ------------------------------------------------------------- the queue */

/** `GET /events/:id/waitlist` — this viewer's own entry, or `null`. */
export async function myWaitlistEntry(eventId: string): Promise<EventWaitlistEntryView | null> {
  return optional(async () =>
    api({ path: `${eventPath(eventId)}/waitlist` }, EventWaitlistEntryViewSchema.loose()),
  );
}

/**
 * `POST /events/:id/waitlist` — join it.
 *
 * Answers **200 with the entry**, position included, so nothing has to be
 * re-read to say where somebody is. A refusal is the caller's to word:
 * `waitlist_not_full` is the ordinary answer while the event has room, and it
 * is an invitation to say Yes rather than a failure (PRD §12 q642).
 */
export async function joinWaitlist(eventId: string, guests = 0): Promise<EventWaitlistEntryView> {
  return api(
    { method: 'POST', path: `${eventPath(eventId)}/waitlist`, body: { guests } },
    EventWaitlistEntryViewSchema.loose(),
  );
}

/** `DELETE /events/:id/waitlist`. Never gated. */
export async function leaveWaitlist(eventId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `${eventPath(eventId)}/waitlist` });
}

/* -------------------------------------------------------------- the code */

/**
 * `POST /events/:id/rsvp/qr` — mint the code to show at the door.
 *
 * **Every ask replaces the last** (ADR-054, ADR-103 §6), so this is called
 * when the person presses a button and never on a screen's read: minting on
 * focus would invalidate the code in somebody's hand every time they came
 * back to the screen.
 */
export async function mintAttendeeCode(eventId: string): Promise<AttendeeQr> {
  return api({ method: 'POST', path: `${eventPath(eventId)}/rsvp/qr` }, AttendeeQrSchema.loose());
}

/** `GET /me/attendance` — `RSVP-3`'s history. */
export async function myAttendance(limit = 25): Promise<AttendanceHistory> {
  const history = await optional(async () =>
    api({ path: `/me/attendance${query({ limit, offset: 0 })}` }, AttendanceHistorySchema.loose()),
  );
  return history ?? { items: [], total: 0 };
}

/* ----------------------------------------------------------- the tickets */

const TierListSchema = z.array(TicketTierSchema.loose());
const OrderListSchema = z.array(TicketOrderSchema.loose());

/** `GET /events/:id/tickets/tiers` — public; drafts are filtered out by the API. */
export async function ticketTiers(eventId: string): Promise<Read<readonly TicketTier[]>> {
  return refusable(async () =>
    api({ path: `${eventPath(eventId)}/tickets/tiers` }, TierListSchema),
  );
}

/** `POST /events/:id/tickets/quote` — writes nothing and holds nothing. */
export async function quoteTickets(
  eventId: string,
  input: TicketOrderInput,
): Promise<Read<TicketQuote>> {
  return refusable(async () =>
    api(
      { method: 'POST', path: `${eventPath(eventId)}/tickets/quote`, body: input },
      TicketQuoteSchema.loose(),
    ),
  );
}

/** `GET /me/tickets` — the wallet. Orders, not tickets (ADR-104 §1). */
export async function myTicketOrders(): Promise<Read<readonly TicketOrder[]>> {
  return refusable(async () => api({ path: '/me/tickets' }, OrderListSchema));
}

/**
 * `GET /me/tickets/:orderId`, which **settles a pending payment on the way**.
 *
 * So opening an order is one of the three doors that finishes a checkout the
 * card network has already taken, and nothing on this screen polls.
 */
export async function myTicketOrder(orderId: string): Promise<Read<TicketOrder>> {
  return refusable(async () =>
    api({ path: `/me/tickets/${encodeURIComponent(orderId)}` }, TicketOrderSchema.loose()),
  );
}

export { isRefused };
