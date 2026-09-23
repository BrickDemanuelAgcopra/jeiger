'use server';

/**
 * The Content consoles' writes (`REV-1`, `COL-1`, `MED-1`, feature map §16, §40).
 *
 * ## A refusal always carries a note, and that is not a convention
 *
 * `MediaDecisionSchema` requires one on a rejection, and the API's own summary
 * says why: "an accusation with no reason cannot be appealed." Review
 * moderation takes an optional note and this console asks for one anyway on the
 * two outcomes that remove something, because `TS-1`'s appeal has to point at
 * a reason and the moderator is the only person who has it.
 *
 * ## Deleting media is separate from rejecting it, and looks it
 *
 * `POST /admin/media/:id/decision` with `rejected` keeps the row and its
 * objects as private moderation evidence. `DELETE /admin/media/:id` removes
 * them. The second is for content that must not remain even as evidence, it is
 * irreversible, and it writes its audit row *before* the deletion so the
 * receipt survives a failure halfway through — the ordering `ErasureService`
 * uses.
 *
 * ## Only public collections may be featured
 *
 * The API refuses a private or unlisted one, because pinning it would put a
 * link on a landing page that answers 404 to everybody who follows it. The form
 * says so rather than letting an operator discover it as a 400.
 */

import { revalidatePath } from 'next/cache';
import type { Route } from 'next';
import { redirect } from 'next/navigation';
import {
  ADMIN_REASON_MAX_LENGTH,
  ADMIN_REASON_MIN_LENGTH,
  CollectionEditorialSlotCreateSchema,
  MediaDecisionSchema,
  ReviewStatusSchema,
} from '@jeiger/contracts';
import { z } from 'zod';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

/* ---------------------------------------------------------------- reviews */

const ModerateReviewSchema = z.object({
  status: ReviewStatusSchema,
  note: z.string().trim().min(1).max(2000).optional(),
});

export interface ReviewWriteResult {
  readonly id: string;
  readonly status: string;
}

export async function moderateReviewAction(
  _previous: ActionResult<ReviewWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<ReviewWriteResult>> {
  const guard = await authorise(form, 'permission.review.moderate');
  if (!guard.ok) return guard;

  const id = String(form.get('reviewId') ?? '');
  if (id.length === 0) return failure('That review could not be identified.');

  const parsed = ModerateReviewSchema.safeParse({
    status: form.get('status'),
    note: text(form, 'note'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That review could not be moderated.');

  if (parsed.data.status === 'removed' && parsed.data.note === undefined) {
    return failure('Removing a review needs a reason — an appeal has to point at something.', {
      fieldErrors: [{ path: 'note', code: 'required', message: 'Say why.' }],
      code: 'validation_failed',
    });
  }

  try {
    const result = await apiFetch<ReviewWriteResult>({
      method: 'POST',
      path: `/admin/reviews/${encodeURIComponent(id)}/moderate`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath('/content/reviews');
    return success({ id: result.id, status: result.status });
  } catch (error) {
    return apiFailure(error, 'That review could not be moderated.');
  }
}

/* ------------------------------------------------- recommendation (P85e) */

/**
 * Recommend a review, or stop recommending it (`REV-2`).
 *
 * ## This is not enforcement, and the difference is the whole feature
 *
 * A review that stops being recommended stays **published, readable and
 * counted**. What moves is `recommended_count` and whether it can be Review of
 * the Day. `moderateReviewAction` above takes somebody's words down; this one
 * says the platform is not vouching for them. Two verbs on one row, and a
 * console that ran them together would make every de-recommendation look like a
 * removal to whoever reads the audit log later.
 *
 * ## A person's decision outranks the machine's, permanently
 *
 * `review.recommendation_thresholds` lets a detector's confidence set this
 * column — but both the nightly pass and the scan write
 * `WHERE recommendation_decided_by IS NULL`, so the moment an operator submits
 * this form the row is theirs and no engine touches it again. That is the same
 * rule `EARNED_BADGES` states for badges and P70 states for verification, and
 * it is why the reason is required at `AdminReasonSchema`'s ten characters:
 * the row it writes is what an author is owed if they ask why.
 *
 * ## It revalidates **and** redirects, because neither alone refreshes the row
 *
 * `revalidatePath` alone does nothing on a dynamic page (P83d) and a redirect
 * alone does nothing when the destination is the page you are already on — the
 * router serves its cached segment. The whole point of this decision is that
 * the row should now read differently, so it does both. `detections.actions.ts`
 * has the finding and the run that produced it.
 *
 * The destination is rebuilt from `REVIEW_STATUSES` and never from a path the
 * form supplied.
 */
export async function setRecommendationAction(
  _previous: ActionResult<never> | undefined,
  form: FormData,
): Promise<ActionResult<never>> {
  const guard = await authorise(form, 'permission.review.moderate');
  if (!guard.ok) return guard;

  const id = String(form.get('reviewId') ?? '');
  if (id.length === 0) return failure('That review could not be identified.');

  const parsed = z
    .object({
      recommended: z.enum(['true', 'false']).transform((value) => value === 'true'),
      reason: z.string().trim().min(ADMIN_REASON_MIN_LENGTH).max(ADMIN_REASON_MAX_LENGTH),
    })
    .safeParse({ recommended: form.get('recommended'), reason: text(form, 'reason') });
  if (!parsed.success) {
    return fromZod(
      parsed.error,
      'Say why, in at least ten characters — this is what an author is owed.',
    );
  }

  try {
    await apiFetch({
      method: 'POST',
      path: `/admin/reviews/${encodeURIComponent(id)}/recommendation`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }

  revalidatePath('/content/reviews');
  const status = ReviewStatusSchema.safeParse(form.get('status'));
  redirect(
    (status.success ? `/content/reviews?status=${status.data}` : '/content/reviews') as Route,
  );
}

/* ------------------------------------------------------------------ media */

export interface MediaWriteResult {
  readonly id: string;
  readonly status: string;
}

export async function decideMediaAction(
  _previous: ActionResult<MediaWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<MediaWriteResult>> {
  const guard = await authorise(form, 'permission.content.moderate');
  if (!guard.ok) return guard;

  const id = String(form.get('mediaId') ?? '');
  if (id.length === 0) return failure('That item could not be identified.');

  const parsed = MediaDecisionSchema.safeParse({
    status: form.get('status'),
    note: text(form, 'note'),
  });
  if (!parsed.success) {
    return fromZod(
      parsed.error,
      'That decision could not be recorded. A rejection must carry a note — an accusation with ' +
        'no reason cannot be appealed.',
    );
  }

  try {
    const result = await apiFetch<MediaWriteResult>({
      method: 'POST',
      path: `/admin/media/${encodeURIComponent(id)}/decision`,
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateMedia(form);
    return success({ id: result.id, status: result.status });
  } catch (error) {
    return apiFailure(error, 'That decision could not be recorded.');
  }
}

/**
 * Remove an item outright, objects included.
 *
 * Irreversible, and distinct from a rejection: this is for content that must
 * not remain even as private moderation evidence. The audit receipt is written
 * before the deletion by the API, so a failure halfway through leaves a record
 * of the intent rather than a silent gap.
 */
export async function deleteMediaAction(
  _previous: ActionResult<{ readonly id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string }>> {
  const guard = await authorise(form, 'permission.content.moderate');
  if (!guard.ok) return guard;

  const id = String(form.get('mediaId') ?? '');
  if (id.length === 0) return failure('That item could not be identified.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/admin/media/${encodeURIComponent(id)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidateMedia(form);
    return success({ id });
  } catch (error) {
    return apiFailure(error, 'That item could not be removed.');
  }
}

/* ------------------------------------------------------------ collections */

const EDITORIAL_PATH = '/content/collections-wishlists';

export interface EditorialWriteResult {
  readonly id: string;
  readonly kind: string;
}

export async function createEditorialSlotAction(
  _previous: ActionResult<EditorialWriteResult> | undefined,
  form: FormData,
): Promise<ActionResult<EditorialWriteResult>> {
  const guard = await authorise(form, 'permission.content.moderate');
  if (!guard.ok) return guard;

  const parsed = CollectionEditorialSlotCreateSchema.safeParse({
    kind: form.get('kind'),
    collectionId: text(form, 'collectionId') ?? '',
    locationId: text(form, 'locationId'),
    position: text(form, 'position') === undefined ? undefined : Number(text(form, 'position')),
    reason: text(form, 'reason') ?? '',
    startsAt: text(form, 'startsAt'),
    endsAt: text(form, 'endsAt'),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That slot could not be created.');

  try {
    const created = await apiFetch<EditorialWriteResult>({
      method: 'POST',
      path: '/admin/collections/editorial',
      body: parsed.data,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(EDITORIAL_PATH);
    return success(created);
  } catch (error) {
    return apiFailure(error, 'That slot could not be created.');
  }
}

export async function deleteEditorialSlotAction(
  _previous: ActionResult<{ readonly id: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ readonly id: string }>> {
  const guard = await authorise(form, 'permission.content.moderate');
  if (!guard.ok) return guard;

  const id = String(form.get('slotId') ?? '');
  if (id.length === 0) return failure('That slot could not be identified.');

  try {
    await apiFetch({
      method: 'DELETE',
      path: `/admin/collections/editorial/${encodeURIComponent(id)}`,
      accessToken: guard.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(EDITORIAL_PATH);
    return success({ id });
  } catch (error) {
    return apiFailure(error, 'That slot could not be unpinned.');
  }
}

/* ----------------------------------------------------------------- shared */

/**
 * Refresh whichever media queue the decision came from.
 *
 * The same queue is reachable from two §40 nodes — *Content ▸ Photos/Videos*
 * and *Profiles ▸ Media* — and a moderator who decided an item must not still
 * see it. The form carries its own path rather than this guessing.
 */
function revalidateMedia(form: FormData): void {
  const from = String(form.get('from') ?? '');
  revalidatePath(from.startsWith('/') ? from : '/content/photos-videos');
}

function text(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

function apiFailure(error: unknown, fallback: string): ActionResult<never> {
  if (error instanceof ApiError) {
    return failure(error.envelope.message, { fieldErrors: error.fieldErrors, code: error.code });
  }
  return failure(fallback);
}
