'use server';

/**
 * The gallery's writes (`MED-1`, feature map §17).
 *
 * ## The upload itself is not here
 *
 * A file is multipart and a Server Action posting one would have to re-encode
 * it through the action boundary. `POST /api/media` — the BFF route handler —
 * is what forwards the bytes to `POST /media`, where the pipeline validates the
 * **magic bytes** (never the extension), caps the pixel count against an image
 * bomb, strips EXIF including the GPS tag, and re-encodes to WebP/AVIF.
 *
 * These actions are what happens *after* an id comes back: the caption, the
 * order, and the removal.
 *
 * ## Reordering sends the whole list
 *
 * `PATCH /galleries/business/:id/order` refuses a partial one, and the API's
 * reason is the right one: applying a subset would silently push whatever it
 * omitted to the end, and a server cannot tell a stale client from a deliberate
 * subset.
 */

import { revalidatePath } from 'next/cache';

import { failure, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFailure } from '@/lib/server/api-failure';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

const EDIT = 'permission.business.edit';

export async function setCaptionAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const mediaId = String(form.get('mediaId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const caption = String(form.get('caption') ?? '').trim();

  try {
    await apiFetch({
      method: 'PATCH',
      path: `/media/${encodeURIComponent(mediaId)}`,
      body: { caption: caption.length === 0 ? null : caption },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'media'));
  return success({ saved: true });
}

export async function reorderGalleryAction(
  _previous: ActionResult<{ saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const mediaIds = form
    .getAll('mediaIds')
    .map((value) => String(value))
    .filter((value) => value.length > 0);

  if (mediaIds.length === 0) {
    return failure('There is nothing to reorder.', { code: 'validation_failed' });
  }

  try {
    await apiFetch({
      method: 'PATCH',
      path: `/galleries/business/${encodeURIComponent(businessId)}/order`,
      body: { mediaIds },
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidatePath(businessPath(businessId, 'media'));
  return success({ saved: true });
}

export async function removeMediaAction(form: FormData): Promise<void> {
  const businessId = String(form.get('businessId') ?? '');
  const mediaId = String(form.get('mediaId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return;

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/media/${encodeURIComponent(mediaId)}`,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch {
    // The gallery re-reads below; a failure shows as the photo still being
    // there, which is the truth.
  }

  revalidatePath(businessPath(businessId, 'media'));
}
