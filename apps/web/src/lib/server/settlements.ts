import 'server-only';

/**
 * Cost-share settlements as the consumer site reads them (P77 · TASK-077b ·
 * `CS-8`, `PAY-3`; feature map §12 "Settlement: Pay", §28 "Organizer Money
 * page"; ADR-085).
 *
 * Two answers to "who is asking", as the invitation reads have (P53):
 *
 * - **by link** — `GET /pay/:chargeId?t=`. The token is the identity, so **no
 *   session is sent** even to a signed-in visitor: a forwarded link is not the
 *   account somebody is signed in as. A token that is not the minted shape is
 *   `not_found` without a round trip.
 * - **signed in** — `GET /me/settlements`, `…/charges/:id`, and the organizer's
 *   `GET /events/:eventId/settlement`; `null` for a 404 (not yours) and for no
 *   session.
 *
 * Every body is parsed with its contracts schema, never cast (P51).
 */

import type { z } from 'zod';
import {
  EventSettlementSchema,
  MySettlementChargeSchema,
  MySettlementsSchema,
  PayLinkViewSchema,
  SettlementPayTokenSchema,
  type EventSettlement,
  type MySettlementCharge,
  type MySettlements,
  type PayLinkView,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export type PayLink =
  { readonly kind: 'ok'; readonly view: PayLinkView } | { readonly kind: 'not_found' };

function parse<T>(route: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

/** The share a pay link names. Never sends the viewer's session. */
export async function payLinkView(chargeId: string, token: string | undefined): Promise<PayLink> {
  if (token === undefined || !SettlementPayTokenSchema.safeParse(token).success) {
    return { kind: 'not_found' };
  }
  const path = `/pay/${encodeURIComponent(chargeId)}?${new URLSearchParams({ t: token }).toString()}`;
  try {
    const payload = await apiFetch<unknown>({ path, forward: await forwardedFromHeaders() });
    // The path carries the token, so the error names the route, not the path.
    return { kind: 'ok', view: parse('GET /pay/:chargeId', PayLinkViewSchema, payload) };
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) {
      return { kind: 'not_found' };
    }
    throw error;
  }
}

async function readSignedIn<T>(
  route: string,
  path: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const payload = await apiFetch<unknown>({
      path,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    return parse(route, schema, payload);
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}

/** What the signed-in account owes or paid, and the settlements of events it organizes. */
export function mySettlements(): Promise<MySettlements | null> {
  return readSignedIn('GET /me/settlements', '/me/settlements', MySettlementsSchema);
}

/** One share the signed-in account owes or paid; `null` when it is not theirs. */
export function mySettlementCharge(chargeId: string): Promise<MySettlementCharge | null> {
  return readSignedIn(
    'GET /me/settlements/charges/:chargeId',
    `/me/settlements/charges/${encodeURIComponent(chargeId)}`,
    MySettlementChargeSchema,
  );
}

/** The organizer's Money view (a payer sees their own line); `null` for anybody else. */
export function eventSettlement(eventId: string): Promise<EventSettlement | null> {
  return readSignedIn(
    'GET /events/:eventId/settlement',
    `/events/${encodeURIComponent(eventId)}/settlement`,
    EventSettlementSchema,
  );
}
