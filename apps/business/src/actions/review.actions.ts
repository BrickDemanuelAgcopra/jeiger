'use server';

/**
 * Replying to a review (`REV-1`, feature map §16's "Public reply / private
 * reply").
 *
 * ## The two visibilities are two different acts
 *
 * A **public** reply is part of the review thread everyone reads — it is the
 * business answering in front of its customers. A **private** one is a message
 * only the reviewer sees, which is where an apology and a refund offer belong.
 * The API refuses to change one into the other afterwards (`ReviewReplyUpdate`
 * carries only a body), because a private apology that became public a week
 * later is a betrayal with a button.
 *
 * So the form makes the choice explicit rather than defaulting, and says what
 * each one means beside it.
 *
 * ## `permission.business.edit` gates the screen
 *
 * There is no `permission.review.*` on the business side — the catalogue's
 * review permissions are the moderator's. Replying to what people said about
 * your shop is part of running the listing, which is what
 * `permission.business.edit` means here; a Billing Only member sees neither the
 * section nor the form.
 */

import { revalidatePath } from 'next/cache';

import { failure, fromZod, success, type ActionResult } from '@/actions/action-result';
import { authorise } from '@/actions/guard';
import { apiFailure } from '@/lib/server/api-failure';
import { businessPath } from '@/lib/routes';
import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { ReplyDraftSchema } from '@jeiger/contracts';
import { ReviewReplyFormSchema } from '@/lib/review-form';

const EDIT = 'permission.business.edit';

export async function replyToReviewAction(
  _previous: ActionResult<{ replyId: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ replyId: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const reviewId = String(form.get('reviewId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  const parsed = ReviewReplyFormSchema.safeParse({
    visibility: form.get('visibility'),
    body: String(form.get('body') ?? ''),
  });
  if (!parsed.success) return fromZod(parsed.error, 'That reply could not be posted.');

  try {
    const created = await apiFetch<{ id: string }>({
      method: 'POST',
      path: `/reviews/${encodeURIComponent(reviewId)}/replies`,
      body: parsed.data,
      accessToken: allowed.auth.token,
      forward: await forwardedFromHeaders(),
    });

    revalidatePath(businessPath(businessId, 'reviews'));
    return success({ replyId: created.id });
  } catch (error) {
    return apiFailure(error);
  }
}

/**
 * TASK-333. Ask for a draft of a reply to a review. It fills the reply box and
 * is **not posted**; the person still chooses who sees it and posts it.
 */
export async function draftReviewReplyAction(
  _previous: ActionResult<{ draft: string }> | undefined,
  form: FormData,
): Promise<ActionResult<{ draft: string }>> {
  const businessId = String(form.get('businessId') ?? '');
  const reviewId = String(form.get('reviewId') ?? '');
  const allowed = await authorise(form, businessId, EDIT);
  if (!allowed.ok) return allowed;

  try {
    const answer = ReplyDraftSchema.loose().safeParse(
      await apiFetch<unknown>({
        method: 'POST',
        path: `/reviews/${encodeURIComponent(reviewId)}/reply-draft`,
        accessToken: allowed.auth.token,
        forward: await forwardedFromHeaders(),
      }),
    );
    if (!answer.success || answer.data.draft === null) {
      return failure('No draft is available right now. Write your reply as usual.', {
        code: 'conflict',
      });
    }
    return success({ draft: answer.data.draft });
  } catch (error) {
    return apiFailure(error);
  }
}
