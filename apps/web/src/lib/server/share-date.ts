import 'server-only';

/**
 * `GET /share-date?t=` — what a Share Date link shows (P69 · `DATE-6`).
 *
 * The link is the identity: whoever holds it may read the date, so the read
 * **never sends the viewer's session** (a signed-in friend who opens it is not
 * the sharer). The answer is parsed with the contracts wire schema, and each
 * refusal the API makes becomes a kind the page says as a sentence:
 * a forged or malformed token is `not_found`; a revoked link and an expired
 * one are both 410 and the envelope's `reason` tells them apart.
 */

import { DateShareViewSchema, InvitationTokenSchema, type DateShareView } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

export type SharedDate =
  | { readonly kind: 'ok'; readonly view: DateShareView }
  | { readonly kind: 'not_found' }
  | { readonly kind: 'revoked' }
  | { readonly kind: 'expired' };

export async function sharedDateByLink(token: string | undefined): Promise<SharedDate> {
  if (token === undefined || !InvitationTokenSchema.safeParse(token).success) {
    return { kind: 'not_found' };
  }
  const path = `/share-date?${new URLSearchParams({ t: token }).toString()}`;
  try {
    const payload = await apiFetch<unknown>({ path, forward: await forwardedFromHeaders() });
    const parsed = DateShareViewSchema.safeParse(payload);
    // The path carries the token, so the error names the route, not the path.
    if (!parsed.success) {
      throw new Error('The API answered GET /share-date with a shape this app does not recognise.');
    }
    return { kind: 'ok', view: parsed.data };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    if (error.status === 404 || error.status === 400) return { kind: 'not_found' };
    if (error.status === 410) {
      return error.envelope.details?.['reason'] === 'share_revoked'
        ? { kind: 'revoked' }
        : { kind: 'expired' };
    }
    throw error;
  }
}
