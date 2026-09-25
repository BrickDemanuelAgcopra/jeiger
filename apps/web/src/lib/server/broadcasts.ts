import 'server-only';

/**
 * Organizer broadcasts, as this app reads them (`NOT-1`; P88d · TASK-088d over
 * P88a's API; ADR-112).
 *
 * ## Who may see the console is the API's answer
 *
 * `GET /broadcasts` is a 403 `not_permitted` (or a 404) for anybody who may
 * not address the subject — an event's editor or host, through
 * `EVENT_RSVPS.roleOf` — so {@link broadcastHistory} answering `null` is the
 * page's `notFound()`. The page never works out who organizes an event.
 *
 * ## The flag is `rules.open`, and the counts carry it too
 *
 * `organizer_broadcasts` ships off and is asked in the service (P82b), so the
 * list is never gated and the preview is. `GET /broadcasts/rules` says whether
 * it is on for this caller; a preview that still answers 403 `flag` (the two
 * can disagree for the flags cache's lifetime) reads as "no count" rather than
 * an error page.
 */

import {
  BroadcastAudiencePreviewSchema,
  BroadcastListSchema,
  BroadcastRulesSchema,
  ReceivedBroadcastSchema,
  type BroadcastAudienceKind,
  type BroadcastList,
  type BroadcastRules,
  type BroadcastSubjectType,
  type ReceivedBroadcast,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/**
 * One signed-in read. `null` for no session, a 401, a 403 and a 404 — each
 * is "not yours to see". A shape this app does not recognise throws naming the
 * **route**, never the path, which would put a broadcast id in a log line.
 */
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
    const parsed = schema.safeParse(payload);
    if (!parsed.success) {
      throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
    }
    return parsed.data;
  } catch (error) {
    if (error instanceof ApiError && [401, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

function subjectQuery(subjectType: BroadcastSubjectType, subjectId: string): URLSearchParams {
  return new URLSearchParams({ subjectType, subjectId });
}

/** The composer's rules for this caller, or `null` without a session. */
export async function broadcastRules(): Promise<BroadcastRules | null> {
  return readSignedIn('GET /broadcasts/rules', '/broadcasts/rules', BroadcastRulesSchema);
}

/** A subject's campaigns with their figures — `null` when it is not this caller's to address. */
export async function broadcastHistory(
  subjectType: BroadcastSubjectType,
  subjectId: string,
): Promise<BroadcastList | null> {
  return readSignedIn(
    'GET /broadcasts',
    `/broadcasts?${subjectQuery(subjectType, subjectId).toString()}`,
    BroadcastListSchema,
  );
}

/** How many people one audience would reach now, or `null` when the API will not count it. */
export async function audienceCount(
  subjectType: BroadcastSubjectType,
  subjectId: string,
  audience: Exclude<BroadcastAudienceKind, 'custom'>,
): Promise<number | null> {
  const query = subjectQuery(subjectType, subjectId);
  query.set('audience', audience);
  const preview = await readSignedIn(
    'GET /broadcasts/audience',
    `/broadcasts/audience?${query.toString()}`,
    BroadcastAudiencePreviewSchema,
  );
  return preview?.count ?? null;
}

/**
 * A broadcast this account was sent — the notification's deep link. `null`
 * is the page's `notFound()`, and it is the same for "does not exist" and
 * "was not sent to you", because the API answers one 404 for both.
 */
export async function receivedBroadcast(broadcastId: string): Promise<ReceivedBroadcast | null> {
  return readSignedIn(
    'GET /me/broadcasts/:id',
    `/me/broadcasts/${encodeURIComponent(broadcastId)}`,
    ReceivedBroadcastSchema,
  );
}
