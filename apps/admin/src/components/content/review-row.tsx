'use client';

/**
 * One review in the moderation queue (`REV-1`, feature map §16, §40).
 *
 * ## Three outcomes, and only one of them is reversible in practice
 *
 * `published` makes it visible and counts it in the aggregate; `pending` holds
 * it; `removed` takes it out of both. The row is kept whatever the outcome, so
 * `TS-1`'s appeal has something to point at, and the aggregate is rebuilt in
 * the same transaction — a removed review stops counting the moment it stops
 * being visible, rather than at the next roll-up.
 *
 * ## Removing asks for a reason and the action insists
 *
 * The API's note is optional; this console's is not, on the outcome that takes
 * somebody's words down. An appeal that cannot say what the objection was is an
 * appeal nobody can decide.
 *
 * ## The text is rendered as text
 *
 * React escapes it. This is a screen whose entire content is stranger-supplied
 * prose read by people with enforcement powers, which makes it the last place
 * in the platform that should interpret markup.
 */

import { useActionState } from 'react';
import { Badge, Button, Input } from '@jeiger/ui';
import type { Review } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { moderateReviewAction, type ReviewWriteResult } from '@/actions/content.actions';
import { FormMessage } from '@/components/form-message';

export function ReviewRow({
  review,
  canModerate,
  csrfField,
}: {
  readonly review: Review;
  readonly canModerate: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<ReviewWriteResult> | undefined,
    FormData
  >(moderateReviewAction, undefined);

  return (
    <article className="space-y-2 border-t border-border py-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">
            {review.rating} / 5
            {review.recommended ? (
              <span className="ml-2 text-xs font-normal text-foreground-muted">recommended</span>
            ) : null}
          </h3>
          <p className="font-mono text-xs break-all text-foreground-subtle">
            {review.entityType} {review.entityId} · by {review.userId}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Badge mono size="sm" tone={toneFor(review.status)}>
            {review.status}
          </Badge>
          {review.mediaIds.length > 0 ? (
            <Badge mono size="sm">{`${review.mediaIds.length} media`}</Badge>
          ) : null}
          <Badge mono size="sm">
            {review.createdAt.slice(0, 10)}
          </Badge>
        </div>
      </header>

      {review.text === null ? (
        <p className="text-xs text-foreground-subtle">A rating with no text.</p>
      ) : (
        <p className="text-sm whitespace-pre-wrap">{review.text}</p>
      )}

      {review.feedback.length > 0 ? (
        <p className="text-xs text-foreground-muted">
          {review.feedback.map((tag) => `${tag.kind}: ${tag.key}`).join(' · ')}
        </p>
      ) : null}

      {canModerate ? (
        <div className="space-y-2">
          <form action={action} className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
            {csrfField}
            <input type="hidden" name="reviewId" value={review.id} />
            <Input
              name="note"
              label="Note"
              hint="Required to remove. It is what an appeal points at."
              error={fieldError(state, 'note')}
            />
            <div className="flex flex-wrap gap-2">
              <Button type="submit" name="status" value="published" size="sm" loading={pending}>
                Publish
              </Button>
              <Button
                type="submit"
                name="status"
                value="pending"
                size="sm"
                variant="secondary"
                loading={pending}
              >
                Hold
              </Button>
              <Button
                type="submit"
                name="status"
                value="removed"
                size="sm"
                variant="ghost"
                loading={pending}
              >
                Remove
              </Button>
            </div>
          </form>
          <FormMessage
            state={state}
            success="Decided. The aggregate was rebuilt in the same transaction."
          />
        </div>
      ) : null}
    </article>
  );
}

function toneFor(status: string): 'success' | 'warning' | 'danger' | 'neutral' {
  if (status === 'published') return 'success';
  if (status === 'pending') return 'warning';
  if (status === 'removed') return 'danger';
  return 'neutral';
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
