import 'server-only';

/**
 * Membership dues and fundraising, as a member and a donor read them
 * (`RSVP-5`; feature map §14 rows 6 and 7; TASK-103c; ADR-150, ADR-151).
 *
 * ## Three answers, as for tickets
 *
 * Both features ship behind flags asked in the reader's own context
 * (`member_dues`, `fundraising`), and a refusal is a 403/409 that keeps the
 * API's reason — not "no plan" and not "no campaign". So these reads carry
 * `tickets.ts`'s `Read<T>`: the value, a refusal, or `null` for "nothing here
 * for you" (404, or no session where one is needed).
 *
 * ## What is public
 *
 * A campaign and its donor list are `@Public()` — the totals bar is the reason
 * somebody followed the link — so they are read with the session when there
 * is one (which fills `mine`) and without it otherwise. A group's dues are
 * not public: the read is the caller's own dues, so a visitor gets `null`.
 *
 * ## Nothing here computes money
 *
 * The dues price arrives resolved on the read (`price`, with the `dues_fee`
 * from `fee_schedule`), a donation's fee arrives on its checkout, and every
 * campaign figure is `fundraisingTotals`'. This side renders them.
 */

import {
  DonationSchema,
  DonorListSchema,
  FundraisingSummarySchema,
  FundraisingViewSchema,
  GroupDuesViewSchema,
  MemberDuesSchema,
  type Donation,
  type DonorList,
  type FundraisingSummary,
  type FundraisingView,
  type GroupDuesView,
  type MemberDues,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';
import { isRefused, type Read, type Refused } from '@/lib/server/tickets';

export { isRefused, type Read, type Refused };

function parse<T>(route: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    // The route, never the path: an id in a log line names somebody's row.
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

function answerOf<T>(error: unknown): Read<T> {
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 401 || error.status === 404 || error.status === 400) return null;
  if ([403, 409, 503].includes(error.status)) {
    return {
      refused: true,
      status: error.status,
      reason: error.denyReason,
      message: error.envelope.message,
    } satisfies Refused;
  }
  throw error;
}

/** A read that needs the caller: `null` without a session. */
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

/**
 * A public read, with the session when there is one. A token the API no
 * longer accepts is retried without it, so an expired cookie costs `mine` and
 * never the totals bar.
 */
async function readOpen<T>(route: string, path: string, schema: z.ZodType<T>): Promise<Read<T>> {
  const token = await accessToken();
  const forward = await forwardedFromHeaders();
  try {
    return parse(route, schema, await apiFetch<unknown>({ path, accessToken: token, forward }));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401 && token !== undefined) {
      try {
        return parse(route, schema, await apiFetch<unknown>({ path, forward }));
      } catch (retry) {
        return answerOf<T>(retry);
      }
    }
    return answerOf<T>(error);
  }
}

const MemberDuesListSchema = z.array(MemberDuesSchema);
const DonationListSchema = z.array(DonationSchema);

/* ------------------------------------------------------------------- dues */

/**
 * `GET /groups/:groupId/dues` — the plan, the caller's own dues and one
 * period's price for them. The API settles a first payment still being
 * decided on the way, so reading this after a 3-D Secure challenge is what
 * turns `pending` into `active` when the webhook is slow.
 */
export async function groupDues(groupId: string): Promise<Read<GroupDuesView>> {
  return readMine(
    'GET /groups/:id/dues',
    `/groups/${encodeURIComponent(groupId)}/dues`,
    GroupDuesViewSchema,
  );
}

/** `GET /me/dues` — every group the caller pays, or has paid, dues to. */
export async function myDues(): Promise<Read<readonly MemberDues[]>> {
  return readMine('GET /me/dues', '/me/dues', MemberDuesListSchema);
}

/* ------------------------------------------------------------ fundraising */

const fundraisingPath = (eventId: string): string =>
  `/events/${encodeURIComponent(eventId)}/fundraising`;

/** `GET /events/:eventId/fundraising` — the campaign, its totals and the caller's own part. */
export async function fundraisingView(eventId: string): Promise<Read<FundraisingView>> {
  return readOpen('GET /events/:id/fundraising', fundraisingPath(eventId), FundraisingViewSchema);
}

/** `GET …/fundraising/donors` — anonymous donors have no name (q1036). */
export async function fundraisingDonors(eventId: string, page = 1): Promise<Read<DonorList>> {
  const query = page > 1 ? `?page=${page}` : '';
  return readOpen(
    'GET /events/:id/fundraising/donors',
    `${fundraisingPath(eventId)}/donors${query}`,
    DonorListSchema,
  );
}

/** `GET /me/donations` — the caller's own gifts, newest first. */
export async function myDonations(): Promise<Read<readonly Donation[]>> {
  return readMine('GET /me/donations', '/me/donations', DonationListSchema);
}

/**
 * `GET …/fundraising/manage` — the organizer's half of §28's Money page
 * (TASK-103d): raised, the `donation_fee` apart, refunded, charged back,
 * pending, every donation and pledge (anonymous donors unnamed, q1036) and the
 * one payout with its `blockedReason`. `null` for a non-editor **and** for a
 * fundraising event whose campaign has not been started — the API answers 404
 * for both, so the page decides from the event view which one it is.
 */
export async function fundraisingSummary(eventId: string): Promise<Read<FundraisingSummary>> {
  return readMine(
    'GET /events/:id/fundraising/manage',
    `${fundraisingPath(eventId)}/manage`,
    FundraisingSummarySchema,
  );
}
