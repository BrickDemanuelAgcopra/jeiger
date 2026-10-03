/**
 * Calls — the web's reads (`SOC-3`, feature map §19 "Voice & video calls";
 * TASK-104b over TASK-104a's routes).
 *
 * | Read | API route |
 * |---|---|
 * | {@link callAvailability} | `GET /calls/availability` |
 * | {@link callHistory} | `GET /me/calls` |
 * | {@link callerName} | `GET /profiles/:userId`, for the incoming sheet |
 *
 * ## Availability never fails a page
 *
 * The consumer layout asks it on every signed-in render to decide whether to
 * listen for rings at all, and a thread asks it to decide whether to draw
 * Call. An API that is down, a session that lapsed or a shape this build does
 * not know all answer `null`, which every caller treats as "no calls here" —
 * the one answer that cannot ring somebody into a broken screen. `cache()`
 * makes the layout's ask and the page's one request on a full load.
 *
 * ## A session (`CallSession`) is never read here
 *
 * Start and accept are the only routes that answer a Jitsi token (ADR-156 §2),
 * so the token reaches the browser only through the action the person pressed
 * — `actions/calls.actions.ts` — and never through a render.
 */

import { cache } from 'react';
import {
  CallAvailabilitySchema,
  CallPageSchema,
  type CallAvailability,
  type CallPage,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch, type ForwardedHeaders } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** Whether calling is open to this person, here; `null` when it cannot be told. */
export const callAvailability = cache(async (): Promise<CallAvailability | null> => {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    const payload = await apiFetch<unknown>({
      path: '/calls/availability',
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = CallAvailabilitySchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
});

/**
 * One page of the viewer's own calls, newest first; `null` when the API
 * refused the page (a stale cursor answers 400).
 */
export async function callHistory(cursor?: string): Promise<CallPage | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  const params = new URLSearchParams({ limit: '30' });
  if (cursor !== undefined) params.set('cursor', cursor);

  let payload: unknown;
  try {
    payload = await apiFetch<unknown>({
      path: `/me/calls?${params.toString()}`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    if (error instanceof ApiError && (error.status === 400 || error.status === 404)) return null;
    throw error;
  }
  const parsed = CallPageSchema.safeParse(payload);
  if (!parsed.success) {
    throw new Error('The API answered GET /me/calls with a shape this app does not recognise.');
  }
  return parsed.data;
}

const ProfileNameSchema = z.object({ displayName: z.string().min(1) });

/**
 * The caller's display name for the incoming sheet, or `null`.
 *
 * Called by the SSE relay while a stream is open, where the request's cookies
 * and headers were read once when it began — so the token and the forwarded
 * headers are arguments rather than read here.
 */
export async function callerName(
  token: string,
  forward: ForwardedHeaders,
  userId: string,
): Promise<string | null> {
  try {
    const payload = await apiFetch<unknown>({
      path: `/profiles/${encodeURIComponent(userId)}`,
      accessToken: token,
      forward,
    });
    const parsed = ProfileNameSchema.safeParse(payload);
    return parsed.success ? parsed.data.displayName : null;
  } catch {
    // A profile hidden by privacy or erased: the sheet says "Someone".
    return null;
  }
}
