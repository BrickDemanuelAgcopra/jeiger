/**
 * Membership dues and fundraising, on the phone (TASK-103c · `RSVP-5`; feature
 * map §14 rows 6 and 7, Consumer column; ADR-150, ADR-151).
 *
 * The same endpoints `apps/web` calls, read off `modules/rsvp/dues.controller.ts`
 * and `fundraising.controller.ts` rather than from memory.
 *
 * ## The card is the web's (q656)
 *
 * Joining dues, paying an owed period and donating each take a card — a saved
 * one charged on-session with a possible 3-D Secure challenge, or a new one in
 * Stripe Elements — and this app carries no Stripe SDK: P73's rule is that a
 * native payment module is not done until it has run on a device, and q656
 * sent a ticket's card to the browser for that reason. So those three are not
 * here: the screens open the web page that takes the card. Everything that
 * takes no card is native — the plan, the price and where the member stands,
 * **stopping** dues (never gated: a switch turned off must not strand anybody
 * paying), the totals bar, the donor list, pledging and withdrawing a pledge,
 * and the member's own lists.
 *
 * ## The usual rules
 *
 * Every response is parsed, never cast (`.loose()`: the phone tolerates a field
 * it does not draw yet); a 404 is a missing section; a 403/409/503 keeps its
 * reason (`refusal.ts`'s `Read<T>`), so "dues are not available here" never
 * reads as "this group takes no dues".
 */

import {
  DonationSchema,
  DonorListSchema,
  DuesPaymentResultSchema,
  FundraisingViewSchema,
  GroupDuesViewSchema,
  MemberDuesSchema,
  PledgeSchema,
  type Donation,
  type DonorList,
  type DuesPaymentResult,
  type FundraisingView,
  type GroupDuesView,
  type MemberDues,
  type Pledge,
  type PledgeInput,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, api, apiVoid } from './client';
import type { Read } from './refusal';

async function refusable<T>(read: () => Promise<T>): Promise<Read<T>> {
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 401 || error.status === 404 || error.status === 400) return null;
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

const groupDuesPath = (groupId: string): string => `/groups/${encodeURIComponent(groupId)}/dues`;
const fundraisingPath = (eventId: string): string =>
  `/events/${encodeURIComponent(eventId)}/fundraising`;

/* -------------------------------------------------------------------- dues */

/** `GET /groups/:groupId/dues` — the plan, the caller's dues and one period's price. */
export async function groupDues(groupId: string): Promise<Read<GroupDuesView>> {
  return refusable(async () => api({ path: groupDuesPath(groupId) }, GroupDuesViewSchema.loose()));
}

/**
 * `POST /groups/:groupId/dues/subscribe` for dues **set to stop** — which
 * carries the cycle on and charges nothing (`DuesMemberService.subscribe`).
 * The screen offers it only for `resume`; should the period have ended between
 * the read and the press, the API charges the saved card on-session and may
 * answer a client secret, which the screen hands to the web.
 */
export async function resumeDues(
  groupId: string,
  idempotencyKey: string,
): Promise<DuesPaymentResult> {
  return api(
    { method: 'POST', path: `${groupDuesPath(groupId)}/subscribe`, idempotencyKey },
    DuesPaymentResultSchema.loose(),
  );
}

/** `DELETE /groups/:groupId/dues` — stop paying. Nothing is charged or refunded. */
export async function cancelDues(groupId: string): Promise<MemberDues> {
  return api({ method: 'DELETE', path: groupDuesPath(groupId) }, MemberDuesSchema.loose());
}

/** `GET /me/dues`. */
export async function myDues(): Promise<Read<readonly MemberDues[]>> {
  return refusable(async () => api({ path: '/me/dues' }, z.array(MemberDuesSchema.loose())));
}

/* ------------------------------------------------------------- fundraising */

/** `GET /events/:eventId/fundraising` — public; with a session it carries `mine`. */
export async function fundraisingView(eventId: string): Promise<Read<FundraisingView>> {
  return refusable(async () =>
    api({ path: fundraisingPath(eventId) }, FundraisingViewSchema.loose()),
  );
}

/** `GET …/fundraising/donors` — an anonymous donor has no name (q1036). */
export async function fundraisingDonors(eventId: string): Promise<Read<DonorList>> {
  return refusable(async () =>
    api({ path: `${fundraisingPath(eventId)}/donors` }, DonorListSchema.loose()),
  );
}

/** `POST …/fundraising/pledge` — a promise, with no card and no money (q1037). */
export async function pledge(eventId: string, input: PledgeInput): Promise<Pledge> {
  return api(
    { method: 'POST', path: `${fundraisingPath(eventId)}/pledge`, body: input },
    PledgeSchema.loose(),
  );
}

/** `DELETE …/fundraising/pledge`. Never gated. */
export async function withdrawPledge(eventId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `${fundraisingPath(eventId)}/pledge` });
}

/** `GET /me/donations`. */
export async function myDonations(): Promise<Read<readonly Donation[]>> {
  return refusable(async () => api({ path: '/me/donations' }, z.array(DonationSchema.loose())));
}
