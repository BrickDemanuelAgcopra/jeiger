'use server';

/**
 * Collections — `COL-1`, feature map §18.
 *
 * > "Save to default 'Want to go' and **Wishlist** collections; custom,
 * > shareable, collaborative collections; featured/city collections"
 *
 * Every action follows P28's four steps and none of them carries a `@Requires`
 * counterpart, because the API's own collections controller carries none —
 * "saving something is not a capability anybody sells". What bounds them is the
 * throttler and the config-owned limits (`collection.max_per_user` and friends),
 * which this app neither knows nor restates.
 *
 * ## Visibility is not a synonym for shareable
 *
 * `SHAREABLE_VISIBILITIES` is `unlisted` and `public`; `private` is neither.
 * The share action therefore fails on a private collection rather than
 * silently promoting it — changing somebody's privacy setting as a side effect
 * of asking for a link is the thing a share button must never do. The UI
 * renders the visibility control beside it so that is a choice rather than a
 * surprise.
 */

import { revalidatePath } from 'next/cache';
import {
  CollectionCreateSchema,
  CollectionItemAddSchema,
  CollectionUpdateSchema,
  isShareable,
  type Collection,
  type CollectionItem,
  type CollectionVisibility,
} from '@jeiger/contracts';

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

/* ------------------------------------------------------------------ helpers */

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }

  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.code,
    });
  }
  return failure(fallback);
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

/**
 * Re-render the collection pages after a write.
 *
 * `revalidatePath` rather than a cache tag: collections are read with the
 * caller's token, so they are *not* in the `"use cache"` layer at all — a
 * `"use cache"` scope cannot read a cookie. What needs invalidating is the
 * rendered route, and these are the two that show a collection.
 */
function revalidateCollections(collectionId?: string): void {
  revalidatePath('/collections');
  if (collectionId !== undefined) revalidatePath(`/collections/${collectionId}`);
}

/* ------------------------------------------------------------- collections */

export async function createCollection(
  _previous: ActionResult<Collection> | undefined,
  form: FormData,
): Promise<ActionResult<Collection>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const description = field(form, 'description');
  const visibility = field(form, 'visibility');

  const parsed = CollectionCreateSchema.safeParse({
    name: field(form, 'name'),
    ...(description === undefined ? {} : { description }),
    ...(visibility === undefined ? {} : { visibility }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That collection could not be created.');

  try {
    const created = await apiFetch<Collection>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: '/collections',
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateCollections();
    return success(created);
  } catch (error) {
    return fromApi(error, 'That collection could not be created.');
  }
}

export async function updateCollection(
  _previous: ActionResult<Collection> | undefined,
  form: FormData,
): Promise<ActionResult<Collection>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  if (collectionId === undefined) return failure('That collection could not be identified.');

  const name = field(form, 'name');
  const description = field(form, 'description');
  const visibility = field(form, 'visibility');

  const parsed = CollectionUpdateSchema.safeParse({
    ...(name === undefined ? {} : { name }),
    ...(description === undefined ? {} : { description }),
    ...(visibility === undefined ? {} : { visibility }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That change could not be saved.');

  try {
    const updated = await apiFetch<Collection>({
      forward: await forwardedFromHeaders(),
      method: 'PATCH',
      path: `/collections/${collectionId}`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateCollections(collectionId);
    return success(updated);
  } catch (error) {
    return fromApi(error, 'That change could not be saved.');
  }
}

export async function deleteCollection(
  _previous: ActionResult<{ deleted: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ deleted: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  if (collectionId === undefined) return failure('That collection could not be identified.');

  try {
    await apiFetch<void>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/collections/${collectionId}`,
      accessToken: guarded.token,
    });
    revalidateCollections();
    return success({ deleted: true });
  } catch (error) {
    // A default collection cannot be deleted — the API answers 409 and its
    // message says why. Passed through rather than reworded.
    return fromApi(error, 'That collection could not be deleted.');
  }
}

/** Mint a share link, replacing any previous one. */
export async function shareCollection(
  _previous: ActionResult<Collection> | undefined,
  form: FormData,
): Promise<ActionResult<Collection>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  if (collectionId === undefined) return failure('That collection could not be identified.');

  const visibility = field(form, 'visibility') as CollectionVisibility | undefined;
  if (visibility !== undefined && !isShareable(visibility)) {
    // Checked before the call so the message is the useful one. The API refuses
    // it too; what this buys is "make it unlisted first" rather than a 409.
    return failure('Make this collection unlisted or public before sharing it.');
  }

  try {
    const shared = await apiFetch<Collection>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/collections/${collectionId}/share`,
      accessToken: guarded.token,
    });
    revalidateCollections(collectionId);
    return success(shared);
  } catch (error) {
    return fromApi(error, 'That link could not be created.');
  }
}

export async function revokeCollectionShare(
  _previous: ActionResult<Collection> | undefined,
  form: FormData,
): Promise<ActionResult<Collection>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  if (collectionId === undefined) return failure('That collection could not be identified.');

  try {
    const revoked = await apiFetch<Collection>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/collections/${collectionId}/share`,
      accessToken: guarded.token,
    });
    revalidateCollections(collectionId);
    return success(revoked);
  } catch (error) {
    return fromApi(error, 'That link could not be revoked.');
  }
}

/* ------------------------------------------------------------------- items */

/**
 * Save an entity into a collection (`COL-1`, and the Save button of `BIZ-5`).
 *
 * Note the asymmetry with the masonry card: the card's **Wishlist** action goes
 * through `POST /products/:id/actions`, because `HOME-3` is an action log whose
 * *effect* is a collection entry. This is the direct path, used by the Save
 * control on a listing and by "add to another collection" — the same table,
 * reached by the endpoint that owns the intent.
 */
export async function addCollectionItem(
  _previous: ActionResult<CollectionItem> | undefined,
  form: FormData,
): Promise<ActionResult<CollectionItem>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  if (collectionId === undefined) return failure('That collection could not be identified.');

  const note = field(form, 'note');
  const parsed = CollectionItemAddSchema.safeParse({
    entityType: field(form, 'entityType'),
    entityId: field(form, 'entityId'),
    ...(note === undefined ? {} : { note }),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That could not be saved.');

  try {
    const item = await apiFetch<CollectionItem>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/collections/${collectionId}/items`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateCollections(collectionId);
    return success(item);
  } catch (error) {
    return fromApi(error, 'That could not be saved.');
  }
}

export async function removeCollectionItem(
  _previous: ActionResult<{ removed: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ removed: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  const itemId = field(form, 'itemId');
  if (collectionId === undefined || itemId === undefined) {
    return failure('That entry could not be identified.');
  }

  try {
    await apiFetch<void>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/collections/${collectionId}/items/${itemId}`,
      accessToken: guarded.token,
    });
    revalidateCollections(collectionId);
    return success({ removed: true });
  } catch (error) {
    return fromApi(error, 'That entry could not be removed.');
  }
}

/* -------------------------------------------------- following and sharing */

export async function setCollectionFollow(
  _previous: ActionResult<{ following: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ following: boolean }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  if (collectionId === undefined) return failure('That collection could not be identified.');

  const following = form.get('following') === 'true';

  try {
    await apiFetch<void>({
      forward: await forwardedFromHeaders(),
      method: following ? 'POST' : 'DELETE',
      path: `/collections/${collectionId}/follow`,
      accessToken: guarded.token,
    });
    revalidateCollections(collectionId);
    return success({ following });
  } catch (error) {
    return fromApi(error, 'That could not be saved.');
  }
}

export async function inviteCollaborator(
  _previous: ActionResult<{ invited: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ invited: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  const userId = field(form, 'userId');
  if (collectionId === undefined || userId === undefined) {
    return failure('That person could not be identified.');
  }

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/collections/${collectionId}/collaborators`,
      body: { userId },
      accessToken: guarded.token,
    });
    revalidateCollections(collectionId);
    return success({ invited: true });
  } catch (error) {
    return fromApi(error, 'That invitation could not be sent.');
  }
}

export async function respondToCollaboration(
  _previous: ActionResult<{ accepted: boolean }> | undefined,
  form: FormData,
): Promise<ActionResult<{ accepted: boolean }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  if (collectionId === undefined) return failure('That invitation could not be identified.');

  const accept = form.get('accept') === 'true';

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/collections/${collectionId}/collaborators/me`,
      body: { accept },
      accessToken: guarded.token,
    });
    revalidateCollections(collectionId);
    return success({ accepted: accept });
  } catch (error) {
    return fromApi(error, 'That invitation could not be answered.');
  }
}

export async function reportCollection(
  _previous: ActionResult<{ reported: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ reported: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const collectionId = field(form, 'collectionId');
  const reason = field(form, 'reason');
  if (collectionId === undefined || reason === undefined) {
    return failure('Choose a reason for the report.');
  }

  const detail = field(form, 'detail');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/collections/${collectionId}/reports`,
      body: { reason, ...(detail === undefined ? {} : { detail }) },
      accessToken: guarded.token,
    });
    return success({ reported: true });
  } catch (error) {
    return fromApi(error, 'That report could not be sent.');
  }
}
