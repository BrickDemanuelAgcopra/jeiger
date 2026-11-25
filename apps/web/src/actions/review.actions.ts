'use server';

/**
 * Reviews — `REV-1`, feature map §16.
 *
 * > "1–5 star + text + media reviews for businesses, products, events, groups;
 * > sorting, helpful votes, owner replies (public/private), reporting"
 *
 * ## Writing a review with photos is three calls, and the order is forced
 *
 * `ReviewMediaOwnerContributor` in `apps/api` spells out why: photos are
 * uploaded to `(review, <id>)` and `ReviewService` checks that every id named
 * in `mediaIds` **already belongs to that review**. So a photo cannot be
 * uploaded before the review it belongs to exists:
 *
 * 1. `POST /reviews/:entityType/:entityId` — the rating and the text.
 * 2. `POST /media` per file, owned by the review the first call returned.
 * 3. the same write again, now naming the ids.
 *
 * That is one extra round trip and it is what keeps "you may only name photos
 * that are yours" true. {@link writeReview} does steps 1 and 3; step 2 goes
 * through `/api/media`, because a file has to be uploaded from the browser and
 * a Server Action carrying megabytes of `FormData` through a React payload is
 * not the same thing as a multipart POST.
 *
 * ## The write is an upsert
 *
 * `REV-1` gives one review per person per entity, so the composer is "write" or
 * "edit" and never "add another". The API's `POST` reflects that, and this app
 * does not pretend otherwise by offering a second form.
 */

import { revalidatePath } from 'next/cache';
import {
  ReviewReplyWriteSchema,
  ReviewWriteSchema,
  type Review,
  type ReviewEntityType,
  type ReviewReply,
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
  if (token === undefined) {
    return failure('Please sign in to leave a review.', { code: 'unauthenticated' });
  }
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

/** Re-render whatever page carried the composer. */
function revalidateSubject(form: FormData): void {
  const path = field(form, 'returnTo');
  // Only a same-origin absolute path, for the reason `safeReturnTo` exists:
  // `revalidatePath` takes a route, and an attacker-supplied one is at worst a
  // wasted invalidation — but the same-origin habit is worth keeping everywhere.
  if (path !== undefined && path.startsWith('/') && !path.startsWith('//')) revalidatePath(path);
}

/* ------------------------------------------------------------- the composer */

/**
 * Write or replace this account's review of an entity.
 *
 * `mediaIds` arrives as a repeated field so the no-photo case posts nothing
 * rather than an empty string that the schema would reject as a malformed uuid.
 */
export async function writeReview(
  _previous: ActionResult<Review> | undefined,
  form: FormData,
): Promise<ActionResult<Review>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const entityType = field(form, 'entityType') as ReviewEntityType | undefined;
  const entityId = field(form, 'entityId');
  if (entityType === undefined || entityId === undefined) {
    return failure('That could not be reviewed.');
  }

  const text = field(form, 'text');
  const mediaIds = form
    .getAll('mediaIds')
    .filter((value): value is string => typeof value === 'string' && value.length > 0);

  // TASK-243h: `key:rating` pairs; the list is sent whole when the form showed it.
  const criteria = form
    .getAll('criteria')
    .filter((value): value is string => typeof value === 'string' && value.includes(':'))
    .map((value) => {
      const [key = '', rating = ''] = value.split(':');
      return { key, rating: Number(rating) };
    });
  const criteriaShown = field(form, 'criteriaShown') === '1';

  const parsed = ReviewWriteSchema.safeParse({
    rating: Number(field(form, 'rating') ?? Number.NaN),
    ...(text === undefined ? {} : { text }),
    ...(mediaIds.length === 0 ? {} : { mediaIds }),
    ...(criteriaShown || criteria.length > 0 ? { criteria } : {}),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That review could not be saved.');

  try {
    const review = await apiFetch<Review>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/reviews/${entityType}/${entityId}`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateSubject(form);
    return success(review);
  } catch (error) {
    return fromApi(error, 'That review could not be saved.');
  }
}

export async function deleteReview(
  _previous: ActionResult<{ deleted: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ deleted: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const reviewId = field(form, 'reviewId');
  if (reviewId === undefined) return failure('That review could not be identified.');

  try {
    await apiFetch<void>({
      forward: await forwardedFromHeaders(),
      method: 'DELETE',
      path: `/reviews/${reviewId}`,
      accessToken: guarded.token,
    });
    revalidateSubject(form);
    return success({ deleted: true });
  } catch (error) {
    return fromApi(error, 'That review could not be deleted.');
  }
}

/* ------------------------------------------------------------------- votes */

/**
 * "Useful" (feature map §16).
 *
 * The API answers with the new count, which is what the button renders — no
 * optimistic increment, because a vote the server rejected (your own review,
 * one you already voted on) that appeared to land is worse than a moment's
 * delay.
 */
export async function voteHelpful(
  _previous: ActionResult<{ helpfulCount: number }> | undefined,
  form: FormData,
): Promise<ActionResult<{ helpfulCount: number }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const reviewId = field(form, 'reviewId');
  if (reviewId === undefined) return failure('That review could not be identified.');

  const helpful = form.get('helpful') !== 'false';

  try {
    return success(
      await apiFetch<{ helpfulCount: number }>({
        forward: await forwardedFromHeaders(),
        method: 'POST',
        path: `/reviews/${reviewId}/helpful`,
        body: { helpful },
        accessToken: guarded.token,
      }),
    );
  } catch (error) {
    return fromApi(error, 'That vote could not be recorded.');
  }
}

/* ----------------------------------------------------------------- replies */

/**
 * An owner's reply (`REV-1`, feature map §16 "public reply / private reply").
 *
 * On the consumer surface this is reachable by a review's *author* replying to
 * an owner's reply — the business side of it belongs to `apps/business` (P33).
 * Both go through the same endpoint, and the API decides who may: a private
 * reply is visible to its author and its addressee alone.
 */
export async function replyToReview(
  _previous: ActionResult<ReviewReply> | undefined,
  form: FormData,
): Promise<ActionResult<ReviewReply>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const reviewId = field(form, 'reviewId');
  if (reviewId === undefined) return failure('That review could not be identified.');

  const parsed = ReviewReplyWriteSchema.safeParse({
    visibility: field(form, 'visibility') ?? 'public',
    body: field(form, 'body'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That reply could not be sent.');

  try {
    const reply = await apiFetch<ReviewReply>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/reviews/${reviewId}/replies`,
      body: parsed.data,
      accessToken: guarded.token,
    });
    revalidateSubject(form);
    return success(reply);
  } catch (error) {
    return fromApi(error, 'That reply could not be sent.');
  }
}

/* ---------------------------------------------------------------- reporting */

export async function reportReview(
  _previous: ActionResult<{ reported: true }> | undefined,
  form: FormData,
): Promise<ActionResult<{ reported: true }>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const reviewId = field(form, 'reviewId');
  const reason = field(form, 'reason');
  if (reviewId === undefined || reason === undefined) {
    return failure('Choose a reason for the report.');
  }

  const detail = field(form, 'detail');
  const replyId = field(form, 'replyId');

  try {
    await apiFetch<unknown>({
      forward: await forwardedFromHeaders(),
      method: 'POST',
      path: `/reviews/${reviewId}/reports`,
      body: {
        reason,
        ...(detail === undefined ? {} : { detail }),
        // Feature map §16: "Report review / **response**". The same endpoint
        // takes both, distinguished by which id is named.
        ...(replyId === undefined ? {} : { replyId }),
      },
      accessToken: guarded.token,
    });
    return success({ reported: true });
  } catch (error) {
    return fromApi(error, 'That report could not be sent.');
  }
}
