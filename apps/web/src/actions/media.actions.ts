'use server';

/**
 * What a viewer can do about a photograph — report it, and delete their own
 * (`MED-1`, feature map §17 rows 3 and 4).
 *
 * These are the two writes behind the Private Detector's cover. The other two
 * things its row names are not writes of this module's:
 *
 * - **View anyway** reaches no server at all. There is no reveal route, no
 *   acknowledgement record and no per-viewer state — a `sensitive` item's
 *   variants are short-TTL signed URLs whatever anybody clicks, because the
 *   item is never promoted to the CDN (ADR-099 §7). Uncovering it is React
 *   state that dies with the page.
 * - **Block** is `blockUser` in `social.actions.ts`, unchanged. A block is
 *   about a person, not a picture, and it already severs the relationship in
 *   both directions — wrapping it here would be a second way to do one thing.
 *
 * ## A control is drawn where the platform would accept it
 *
 * `DELETE /media/:id` answers 403 for anybody who is neither the uploader nor
 * a manager of the entity the item hangs off, and the wire shape says nothing
 * about which of those the viewer is. So the **surface** decides whether to
 * draw the control — a library of your own photographs draws it, a stranger's
 * gallery does not — and this action is what the drawn one calls. P54's rule:
 * a control that 403s is worse than a sentence saying who may.
 *
 * ## Reporting says nothing back about the item
 *
 * `POST /media/:id/report` is a 202 and tells the reporter nothing about what
 * happens next, deliberately. So the success here is a flat acknowledgement
 * and the card it was pressed on stays: there is nothing on the page for the
 * answer to change, which is exactly the case P53 records as **not** needing a
 * `redirect()`.
 */

import { revalidatePath } from 'next/cache';
import { IdSchema, MediaReportSchema } from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';
import {
  failure,
  fromZod,
  success,
  type ActionFailure,
  type ActionResult,
} from '@/actions/action-result';

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined) {
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  }
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

/** A same-origin path this app drew, so a caller cannot make us revalidate anything. */
const ReturnToSchema = z
  .string()
  .max(512)
  .refine((value) => value.startsWith('/') && !value.startsWith('//') && !value.includes('\\'));

const ReportInputSchema = MediaReportSchema.extend({ mediaId: IdSchema }).strict();

/** `POST /media/:id/report` — feature map §17 row 3, "Report image/video". */
export async function reportMedia(
  _previous: ActionResult<{ reported: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ reported: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const parsed = ReportInputSchema.safeParse({
    mediaId: field(form, 'mediaId') ?? '',
    reason: field(form, 'reason') ?? '',
    ...(field(form, 'detail') === undefined ? {} : { detail: field(form, 'detail') }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That report could not be sent.');

  try {
    await apiFetch({
      method: 'POST',
      path: `/media/${encodeURIComponent(parsed.data.mediaId)}/report`,
      body: {
        reason: parsed.data.reason,
        ...(parsed.data.detail === undefined ? {} : { detail: parsed.data.detail }),
      },
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That report could not be sent.');
  }
  return success({ reported: true });
}

/**
 * `DELETE /media/:id` — the cover's third control, for a viewer who may.
 *
 * The item and its bytes go from both buckets, original included. This one
 * **does** change what the page renders — the photograph it was pressed on is
 * gone — so it revalidates the path it was drawn on. It does not `redirect()`:
 * the page is still the right page, and there is no query value to carry.
 */
export async function deleteMedia(
  _previous: ActionResult<{ deleted: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ deleted: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const mediaId = IdSchema.safeParse(field(form, 'mediaId'));
  if (!mediaId.success) return failure('That photo could not be deleted.');
  const returnTo = ReturnToSchema.safeParse(field(form, 'returnTo'));

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/media/${encodeURIComponent(mediaId.data)}`,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That photo could not be deleted.');
  }
  if (returnTo.success) revalidatePath(returnTo.data);
  return success({ deleted: true });
}

/** The API's own words and a stable code; a 403 keeps whose refusal it was. */
function apiFailure(error: unknown, fallback: string): ActionFailure {
  if (!(error instanceof ApiError)) return failure(fallback);
  if (error.status === 403) {
    return failure(error.envelope.message || 'That is not yours to do.', { code: 'forbidden' });
  }
  if (error.status === 404) {
    return failure('That photo is no longer here.', { code: 'not_found' });
  }
  return failure(error.envelope.message || fallback, { code: error.code });
}
