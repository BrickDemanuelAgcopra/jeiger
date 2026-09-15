import 'server-only';

/**
 * Invitations and the organizer's response console, as the pages read them
 * (P53 · `CS-4`, `CS-5`, `CS-6`; PDD §8.4; feature map §12).
 *
 * Three reads, three different answers to "who is asking":
 *
 * - **by link** — `GET /i/:eventId?t=`. The token is the identity, so **no
 *   session token is sent** even to a signed-in visitor: somebody forwarded a
 *   link is not the account they are signed in as, and the API must judge the
 *   link alone. A token that is not even the right shape is `not_found` without
 *   a round trip. The API's refusals keep their meaning — 404 forged, 409 spent,
 *   410 expired (ADR-054 §3) — because the page says something different for
 *   each; a 409 that is not `invitation_used` is the same "cannot be answered"
 *   as a spent link.
 * - **in-app** — `GET /events/:eventId/invitation`. The session says who;
 *   `null` for a 404 (not on the list, or not sent) and for no session.
 * - **the console** — `GET /events/:eventId/responses`, the organizer's only;
 *   `null` for anybody else, which the page turns into `notFound()`.
 *
 * Every body is parsed with its contracts schema, never cast.
 */

import type { z } from 'zod';
import {
  EventResponsesViewSchema,
  InvitationTokenSchema,
  InvitationViewSchema,
  type EventResponsesView,
  type InvitationView,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export type LinkInvitation =
  | { readonly kind: 'ok'; readonly view: InvitationView }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'used' }
  | { readonly kind: 'expired'; readonly expiresAt: string | null };

function parse<T>(path: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${path} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

const eventPath = (eventId: string): string => `/events/${encodeURIComponent(eventId)}`;

/** The invitation a link opens. Never sends the viewer's session. */
export async function invitationByLink(
  eventId: string,
  token: string | undefined,
): Promise<LinkInvitation> {
  if (token === undefined || !InvitationTokenSchema.safeParse(token).success) {
    return { kind: 'not_found' };
  }
  const path = `/i/${encodeURIComponent(eventId)}?${new URLSearchParams({ t: token }).toString()}`;
  try {
    const payload = await apiFetch<unknown>({ path, forward: await forwardedFromHeaders() });
    // The path carries the token, so the error names the route, not the path.
    return { kind: 'ok', view: parse('GET /i/:eventId', InvitationViewSchema, payload) };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || error.status === 400) return { kind: 'not_found' };
    if (error.status === 409) return { kind: 'used' };
    if (error.status === 410) {
      const expiresAt = error.envelope.details?.['expiresAt'];
      return { kind: 'expired', expiresAt: typeof expiresAt === 'string' ? expiresAt : null };
    }
    throw error;
  }
}

async function readSignedIn<T>(path: string, schema: z.ZodType<T>): Promise<T | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const payload = await apiFetch<unknown>({
      path,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    return parse(path, schema, payload);
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

/** This account's own invitation to the event, in-app (`CS-5`). */
export async function myInvitation(eventId: string): Promise<InvitationView | null> {
  return readSignedIn(`${eventPath(eventId)}/invitation`, InvitationViewSchema);
}

/** The organizer response console (`CS-6`). */
export async function eventResponses(eventId: string): Promise<EventResponsesView | null> {
  return readSignedIn(`${eventPath(eventId)}/responses`, EventResponsesViewSchema);
}
