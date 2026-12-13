/**
 * One file to `POST /api/media`, from wherever this app uploads one.
 *
 * The bytes travel as the browser picked them (the route forwards the multipart
 * body untouched, so the API's magic-byte sniff sees the real file), and the
 * CSRF token rides in the header because a `fetch` posts no hidden field.
 */

import { csrfHeader } from '@/lib/client/csrf-client';

export type MediaOwnerKind =
  | 'business'
  | 'product'
  | 'conversation'
  | 'group'
  | 'network'
  | 'venue_payment'
  // TASK-295: a permit's proof files.
  | 'permit';

export interface UploadPayload {
  readonly id?: string;
  readonly message?: string;
  readonly status?: string;
  readonly variants?: Record<string, { url?: string; signedUrl?: string }>;
}

export type UploadOutcome =
  | { readonly ok: true; readonly payload: UploadPayload & { readonly id: string } }
  | {
      readonly ok: false;
      /** The API's own reason, when it gave one. */
      readonly message: string | undefined;
      readonly status: number;
    };

/**
 * The upload's answer, or `{}` when it is not JSON.
 *
 * Something in front of the app (NGINX's 413, a gateway's 502) answers with
 * HTML; `response.json()` would throw and the person would read "Something
 * went wrong" for a file that was simply too large.
 */
export async function uploadPayloadOf(response: Response): Promise<UploadPayload> {
  try {
    const parsed: unknown = JSON.parse(await response.text());
    return typeof parsed === 'object' && parsed !== null ? (parsed as UploadPayload) : {};
  } catch {
    return {};
  }
}

export async function uploadMedia(
  file: File,
  ownerType: MediaOwnerKind,
  ownerId: string,
): Promise<UploadOutcome> {
  const body = new FormData();
  body.set('file', file, file.name);
  body.set('ownerType', ownerType);
  body.set('ownerId', ownerId);
  try {
    const response = await fetch('/api/media', {
      method: 'POST',
      body,
      headers: csrfHeader(),
      credentials: 'same-origin',
    });
    const payload = await uploadPayloadOf(response);
    if (!response.ok || payload.id === undefined) {
      return { ok: false, message: payload.message, status: response.status };
    }
    return { ok: true, payload: { ...payload, id: payload.id } };
  } catch {
    return { ok: false, message: undefined, status: 0 };
  }
}
