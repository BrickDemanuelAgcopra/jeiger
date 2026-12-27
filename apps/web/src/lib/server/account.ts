import 'server-only';

/**
 * Account settings — `AUTH-3` to `AUTH-6`, `AUTH-8`, feature map §1.
 *
 * Everything a person can do to their own account that is not a profile edit:
 * the identifiers they sign in with, the second factors, the devices holding a
 * session, the data-protection rights, and the history of what has been done to
 * them.
 *
 * ## The two identifiers are not symmetrical, and the screen shows that
 *
 * A **phone number** is attached and changed through `/auth/phone/*`, which
 * proves the number by sending a code to it. An **address** is moved through
 * `/me/account/email`, which proves it by sending a link to it. Both prove
 * reachability before adopting; they differ only in the channel.
 *
 * A **password** is changed through the reset flow, and that is not a
 * workaround — `POST /auth/password/forgot` mails a single-use link and
 * `POST /auth/password/reset` sets the new one, ending every session. There is
 * no signed-in "old password, new password" route, and building the screen as
 * though there were would have meant inventing one.
 *
 * ## Nothing here is cached
 *
 * Every read is about one caller and several are security state — a session
 * list a minute stale is a device somebody has already revoked, still shown as
 * live. A `"use cache"` scope cannot read a cookie anyway, which is the
 * structural version of the same rule.
 */

import {
  EmailVerificationStatusSchema,
  type ActivityPage,
  type DataRequest,
  type EmailVerificationStatus,
  type MfaStatusResponse,
  type SessionSummary,
} from '@jeiger/contracts';

import { forwardedFromHeaders } from '@/lib/server/bff';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { accessToken } from '@/lib/server/session';

/**
 * `GET /me/account/email/verification` — whether the signed-in account's address
 * is confirmed (`AUTH-3`, TASK-306). `null` when there is no usable session.
 */
export async function emailVerificationStatus(): Promise<EmailVerificationStatus | null> {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    const parsed = EmailVerificationStatusSchema.safeParse(
      await apiFetch<unknown>({
        forward: await forwardedFromHeaders(),
        path: '/me/account/email/verification',
        accessToken: token,
      }),
    );
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

/** `GET /auth/sessions` — the device list (`AUTH-3`, feature map §1). */
export async function sessions(): Promise<readonly SessionSummary[]> {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const response = await apiFetch<{ sessions: SessionSummary[] }>({
      forward: await forwardedFromHeaders(),
      path: '/auth/sessions',
      accessToken: token,
    });
    return response.sessions;
  } catch {
    return [];
  }
}

/** `GET /me/mfa` — which second factors exist, and whether they are required. */
export async function mfaStatus(): Promise<MfaStatusResponse | null> {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    return await apiFetch<MfaStatusResponse>({
      forward: await forwardedFromHeaders(),
      path: '/me/mfa',
      accessToken: token,
    });
  } catch {
    return null;
  }
}

/** `GET /me/account/requests` — every export, erasure and recovery asked for. */
export async function dataRequests(): Promise<readonly DataRequest[]> {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const response = await apiFetch<{ requests: DataRequest[] }>({
      forward: await forwardedFromHeaders(),
      path: '/me/account/requests',
      accessToken: token,
    });
    return response.requests;
  } catch {
    return [];
  }
}

/**
 * `GET /me/activity` — the audit trail (`AUTH-8`).
 *
 * Keyset paging through an opaque cursor the API mints from Cassandra's own
 * page state. Never a page *number*: the table is clustered on a mixed order
 * and an offset into it would skip rows as new ones arrive.
 */
export async function activity(
  options: { readonly limit?: number; readonly cursor?: string } = {},
): Promise<ActivityPage> {
  const empty: ActivityPage = { items: [], nextCursor: null, hasMore: false };

  const token = await accessToken();
  if (token === undefined) return empty;

  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.cursor !== undefined) params.set('cursor', options.cursor);

  try {
    return await apiFetch<ActivityPage>({
      forward: await forwardedFromHeaders(),
      path: `/me/activity${params.size === 0 ? '' : `?${params.toString()}`}`,
      accessToken: token,
    });
  } catch {
    return empty;
  }
}

/**
 * `GET /me/account/exports/:id/:token` — turn an emailed link into a download.
 *
 * Answers a signed URL good for five minutes, so the object store never sees a
 * long-lived signature. The three failure modes are distinct and the page shows
 * them differently: 404 is "no such download", 409 is "still being prepared"
 * and 410 is "the window has closed and the file is gone" — which is not an
 * error so much as the retention policy working.
 */
export async function exportDownload(
  id: string,
  token: string,
): Promise<
  | { readonly kind: 'ready'; readonly url: string; readonly expiresAt: string }
  | { readonly kind: 'missing' | 'preparing' | 'expired' | 'unavailable' }
> {
  const session = await accessToken();
  if (session === undefined) return { kind: 'unavailable' };

  try {
    const grant = await apiFetch<{ url: string; expiresAt: string }>({
      forward: await forwardedFromHeaders(),
      path: `/me/account/exports/${encodeURIComponent(id)}/${encodeURIComponent(token)}`,
      accessToken: session,
    });
    return { kind: 'ready', url: grant.url, expiresAt: grant.expiresAt };
  } catch (error) {
    if (!(error instanceof ApiError)) return { kind: 'unavailable' };
    if (error.status === 404) return { kind: 'missing' };
    if (error.status === 409) return { kind: 'preparing' };
    if (error.status === 410) return { kind: 'expired' };
    return { kind: 'unavailable' };
  }
}

/**
 * Whether this session's account is scheduled for deletion, and until when.
 *
 * Read from the session's own viewer rather than a route of its own: `AUTH-6`'s
 * banner has to appear on every page of a deleted-but-restorable account, and a
 * request per page for a field that is almost always `null` would be a round
 * trip to learn nothing.
 */
export interface DeletionState {
  readonly deletedAt: string;
  readonly restoreUntil: string;
}
