'use server';

/**
 * The page, Posts and Portfolio consoles' writes (P82b · `PAGE-1`; feature map
 * §25 rows 1, 2 and 3).
 *
 * | Action | Route | Permission |
 * | --- | --- | --- |
 * | `saveBrandingAction` | `PATCH /businesses/:id/page` | `permission.business.edit` |
 * | `clearBrandingAction` | `DELETE /businesses/:id/page` | `permission.business.edit` |
 * | `createPostAction` | `POST /businesses/:id/posts` | `permission.marketing.manage` |
 * | `updatePostAction` | `PUT /businesses/:id/posts/:postId` | `permission.marketing.manage` |
 * | `publishPostAction` | `POST /businesses/:id/posts/:postId/publish` | `permission.marketing.manage` |
 * | `removePostAction` | `DELETE /businesses/:id/posts/:postId` | `permission.marketing.manage` |
 * | `saveAlbumAction` | `POST\|PUT /businesses/:id/portfolio[/:albumId]` | `permission.marketing.manage` |
 * | `removeAlbumAction` | `DELETE /businesses/:id/portfolio/:albumId` | `permission.marketing.manage` |
 * | `reorderAlbumsAction` | `PUT /businesses/:id/portfolio/order` | `permission.marketing.manage` |
 *
 * ## Two permissions, because the API asks two
 *
 * The logo, the custom CTA and the slideshow are the **listing's own
 * presentation** and sit with the photos and the hours under
 * `permission.business.edit`; a post and an album are Marketing's, which §38
 * describes as "Posts, portfolio, branding, ads" in as many words. A Marketing
 * account therefore writes posts and cannot change the logo, which is the
 * ladder working rather than an oversight.
 *
 * ## The forms are drawn unconditionally and the write answers
 *
 * `@Requires('branding')` and `@Requires('portfolio')` are the API's, and
 * `portfolio`'s step 3 needs the listing's categories — which the guard puts on
 * the **write** request alone. So this app cannot know in advance whether a
 * save will be refused, and a plan denial arrives as `reason: 'plan'` with the
 * API's own `upgradePath`. The P81b rule.
 *
 * Which writes are gated is worth restating because it is the shape of the
 * section: **adding is gated and taking down is not.** Removing a post,
 * removing an album and clearing the branding carry no capability at all, so a
 * business whose plan lapsed can still take its own content down.
 *
 * ## One action per decision
 *
 * `publishPostAction` is not `updatePostAction` with a flag, and
 * `removePostAction` is not either, so no button can be re-pointed by editing
 * the page — the hidden field a browser sends is whatever the browser feels
 * like sending.
 */

import { revalidatePath } from 'next/cache';
import type { OwnerBusinessPost, PortfolioAlbum } from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import {
  AlbumWriteSchema,
  PageBrandingWriteSchema,
  PostWriteSchema,
  emptyToNull,
  movedByOne,
  parseAlbumForm,
  parseBrandingForm,
  parsePostForm,
} from '@/lib/business-page-form';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { apiFailure } from '@/lib/server/api-failure';
import { forwardedFromHeaders } from '@/lib/server/bff';

const EDIT = 'permission.business.edit';
const MARKETING = 'permission.marketing.manage';

const base = (businessId: string): string => `/businesses/${encodeURIComponent(businessId)}`;

/** Every screen this section owns, so a save on one is seen by the others. */
function revalidateSection(businessId: string): void {
  for (const segment of ['listing', 'posts', 'portfolio']) {
    revalidatePath(businessPath(businessId, segment));
  }
}

async function call<T>(
  token: string,
  request: {
    readonly method: 'POST' | 'PUT' | 'PATCH' | 'DELETE';
    readonly path: string;
    readonly body?: unknown;
  },
): Promise<T> {
  return apiFetch<T>({ ...request, accessToken: token, forward: await forwardedFromHeaders() });
}

const idOf = (form: FormData, field: string): z.ZodSafeParseResult<string> =>
  z.uuid().safeParse(form.get(field));

/* ---------------------------------------------------------------- branding */

export async function saveBrandingAction(
  _previous: ActionResult<{ readonly saved: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly saved: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = PageBrandingWriteSchema.safeParse(parseBrandingForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That page could not be saved as written.');

  try {
    await call(allowed.auth.token, {
      method: 'PATCH',
      path: `${base(businessId)}/page`,
      body: parsed.data,
    });
  } catch (error) {
    return apiFailure(error);
  }

  revalidateSection(businessId);
  return success({ saved: true });
}

/**
 * Take the logo, the CTA and the slideshow off the page.
 *
 * Never gated, and never destructive of anything else: the photos it named are
 * still in the gallery, so this is "stop showing them here".
 */
export async function clearBrandingAction(
  _previous: ActionResult<{ readonly cleared: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly cleared: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  try {
    await call(allowed.auth.token, { method: 'DELETE', path: `${base(businessId)}/page` });
  } catch (error) {
    return apiFailure(error);
  }

  revalidateSection(businessId);
  return success({ cleared: true });
}

/* ------------------------------------------------------------------- posts */

/**
 * Save a post — a draft, one scheduled for an instant, or one that goes live
 * now because the instant is already past.
 *
 * The timezone comes from the form because it came from the listing the page
 * read: a wall clock belongs to the place, and resolving it in the server's own
 * zone would put every schedule in UTC (the P54 rule).
 */
export async function createPostAction(
  _previous: ActionResult<OwnerBusinessPost> | undefined,
  form: FormData,
): Promise<ActionResult<OwnerBusinessPost>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MARKETING);
  if (!allowed.ok) return allowed;

  const parsed = PostWriteSchema.safeParse(
    parsePostForm(form, emptyToNull(String(form.get('timezone') ?? ''))),
  );
  if (!parsed.success) return fromZod(parsed.error, 'That post could not be saved as written.');

  try {
    const saved = await call<OwnerBusinessPost>(allowed.auth.token, {
      method: 'POST',
      path: `${base(businessId)}/posts`,
      body: parsed.data,
    });
    revalidateSection(businessId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

export async function updatePostAction(
  _previous: ActionResult<OwnerBusinessPost> | undefined,
  form: FormData,
): Promise<ActionResult<OwnerBusinessPost>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MARKETING);
  if (!allowed.ok) return allowed;

  const postId = idOf(form, 'postId');
  if (!postId.success) return failure('That post could not be identified.');

  const parsed = PostWriteSchema.safeParse(
    parsePostForm(form, emptyToNull(String(form.get('timezone') ?? ''))),
  );
  if (!parsed.success) return fromZod(parsed.error, 'That post could not be saved as written.');

  try {
    const saved = await call<OwnerBusinessPost>(allowed.auth.token, {
      method: 'PUT',
      path: `${base(businessId)}/posts/${postId.data}`,
      body: parsed.data,
    });
    revalidateSection(businessId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

/** Put a draft or a scheduled post live now. Refused on one already live. */
export async function publishPostAction(
  _previous: ActionResult<OwnerBusinessPost> | undefined,
  form: FormData,
): Promise<ActionResult<OwnerBusinessPost>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MARKETING);
  if (!allowed.ok) return allowed;

  const postId = idOf(form, 'postId');
  if (!postId.success) return failure('That post could not be identified.');

  try {
    const saved = await call<OwnerBusinessPost>(allowed.auth.token, {
      method: 'POST',
      path: `${base(businessId)}/posts/${postId.data}/publish`,
    });
    revalidateSection(businessId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * Take a post down.
 *
 * A tombstone rather than a delete: the row survives without its body, so a
 * Trust & Safety case that named it still points at something. Never gated.
 */
export async function removePostAction(
  _previous: ActionResult<{ readonly removed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly removed: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MARKETING);
  if (!allowed.ok) return allowed;

  const postId = idOf(form, 'postId');
  if (!postId.success) return failure('That post could not be identified.');

  try {
    await call(allowed.auth.token, {
      method: 'DELETE',
      path: `${base(businessId)}/posts/${postId.data}`,
      body: { reason: emptyToNull(String(form.get('reason') ?? '')) },
    });
    revalidateSection(businessId);
    return success({ removed: true });
  } catch (error) {
    return apiFailure(error);
  }
}

/* --------------------------------------------------------------- portfolio */

/**
 * Create or replace an album.
 *
 * One action for both, because `PUT` on this API is a **full replace** — an
 * omitted field becomes `null`, not "unchanged" — so the editor always sends
 * the whole album and the only difference is whether it already has an id.
 */
export async function saveAlbumAction(
  _previous: ActionResult<PortfolioAlbum> | undefined,
  form: FormData,
): Promise<ActionResult<PortfolioAlbum>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MARKETING);
  if (!allowed.ok) return allowed;

  const parsed = AlbumWriteSchema.safeParse(parseAlbumForm(form));
  if (!parsed.success) return fromZod(parsed.error, 'That album could not be saved as written.');

  const existing = String(form.get('albumId') ?? '').trim();
  const albumId = existing.length === 0 ? undefined : z.uuid().safeParse(existing);
  if (albumId !== undefined && !albumId.success) {
    return failure('That album could not be identified.');
  }

  try {
    const saved = await call<PortfolioAlbum>(allowed.auth.token, {
      method: albumId === undefined ? 'POST' : 'PUT',
      path:
        albumId === undefined
          ? `${base(businessId)}/portfolio`
          : `${base(businessId)}/portfolio/${albumId.data}`,
      body: parsed.data,
    });
    revalidateSection(businessId);
    return success(saved);
  } catch (error) {
    return apiFailure(error);
  }
}

/** Take an album down. Never gated, for the reason removing a post is not. */
export async function removeAlbumAction(
  _previous: ActionResult<{ readonly removed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly removed: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MARKETING);
  if (!allowed.ok) return allowed;

  const albumId = idOf(form, 'albumId');
  if (!albumId.success) return failure('That album could not be identified.');

  try {
    await call(allowed.auth.token, {
      method: 'DELETE',
      path: `${base(businessId)}/portfolio/${albumId.data}`,
    });
    revalidateSection(businessId);
    return success({ removed: true });
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * Move an album up or down.
 *
 * The **whole order** goes over the wire, because a position is only
 * meaningful beside its siblings and the API refuses a partial list
 * (`reorder_incomplete`). The page sends every id it drew and the direction of
 * the one that moved, so two people reordering at once cannot interleave into
 * an order neither chose — the second one's list no longer matches and the API
 * says so.
 */
export async function reorderAlbumsAction(
  _previous: ActionResult<{ readonly reordered: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly reordered: true }>> {
  const businessId = String(form.get('businessId') ?? '');
  const allowed = await authorise(form, businessId, MARKETING);
  if (!allowed.ok) return allowed;

  const parsed = z
    .array(z.uuid())
    .min(1)
    .max(500)
    .safeParse(form.getAll('albumIds').map((value) => String(value)));
  if (!parsed.success) return failure('That order could not be read.');

  const moving = String(form.get('albumId') ?? '');
  const direction = String(form.get('direction') ?? '');
  const ids = movedByOne(parsed.data, moving, direction === 'up' ? -1 : 1);
  if (ids === undefined) return failure('That album is not in this list.');

  try {
    await call(allowed.auth.token, {
      method: 'PUT',
      path: `${base(businessId)}/portfolio/order`,
      body: { ids },
    });
    revalidateSection(businessId);
    return success({ reordered: true });
  } catch (error) {
    return apiFailure(error);
  }
}
