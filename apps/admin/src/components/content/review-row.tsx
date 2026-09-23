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
 *
 * ## Recommendation is a second decision, and it is not moderation (P85e)
 *
 * `REV-2`'s recommended/not-recommended split rides the same row and is
 * deliberately a separate control with a separate verb. Removing takes
 * somebody's words down; de-recommending leaves them **published, readable and
 * counted** and only stops the platform vouching for them.
 *
 * Two things about it belong on the screen rather than in a document nobody
 * opens. **A person's decision is permanent**: the nightly pass and the
 * detector scan both write `WHERE recommendation_decided_by IS NULL`, so
 * submitting this form takes the row away from the engine for good. And **the
 * machine's reasoning is admin-only** — the finding kind and the confidence are
 * shown here and never on the consumer response, because a score beside
 * somebody's name is an accusation.
 */

import { useActionState } from 'react';
import { Badge, Button, Input } from '@jeiger/ui';
import type { AdminReview } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  moderateReviewAction,
  setRecommendationAction,
  type ReviewWriteResult,
} from '@/actions/content.actions';
import { FormMessage } from '@/components/form-message';

export function ReviewRow({
  review,
  canModerate,
  status,
  csrfField,
}: {
  readonly review: AdminReview;
  readonly canModerate: boolean;
  /** The queue filter in the address bar, so a decision lands back on this page. */
  readonly status: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<ReviewWriteResult> | undefined,
    FormData
  >(moderateReviewAction, undefined);
  const [recommendState, recommendAction, recommendPending] = useActionState<
    ActionResult<never> | undefined,
    FormData
  >(setRecommendationAction, undefined);

  return (
    <article className="space-y-2 border-t border-border py-3">
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="text-sm font-medium">
            {review.rating} / 5
            <span
              className={`ml-2 text-xs font-normal ${
                review.recommended ? 'text-foreground-muted' : 'text-warning'
              }`}
              data-testid="review-recommended"
            >
              {review.recommended ? 'recommended' : 'not recommended'}
            </span>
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

      <RecommendationNote review={review} />

      {canModerate ? (
        <div className="space-y-2">
          <form action={recommendAction} className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
            {csrfField}
            <input type="hidden" name="reviewId" value={review.id} />
            <input type="hidden" name="status" value={status} />
            <Input
              name="reason"
              label="Recommendation reason"
              minLength={10}
              maxLength={500}
              hint="At least ten characters. Deciding this by hand takes the row away from the nightly rule engine for good."
              error={fieldError(recommendState, 'reason')}
            />
            <div className="flex flex-wrap gap-2">
              <Button
                type="submit"
                name="recommended"
                value="true"
                size="sm"
                variant="secondary"
                loading={recommendPending}
              >
                Recommend
              </Button>
              <Button
                type="submit"
                name="recommended"
                value="false"
                size="sm"
                variant="ghost"
                loading={recommendPending}
              >
                Stop recommending
              </Button>
            </div>
          </form>
          <FormMessage state={recommendState} />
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

/**
 * What decided this review's recommendation, where anything did.
 *
 * Three states and they are not interchangeable. **A person** is named and the
 * decision is final. **A detector** is named with the finding kind and the
 * confidence, which is the only place either appears — the consumer response
 * carries neither. **Nobody** is the shipped state, because
 * `review.recommendation_thresholds` has no row at all: every review is
 * recommended and nothing has assessed it, which is an honest thing to say and
 * a different thing from "assessed and approved".
 */
function RecommendationNote({ review }: { readonly review: AdminReview }): React.JSX.Element {
  const { recommendation } = review;

  if (recommendation.decidedBy !== null) {
    return (
      <p className="text-xs text-foreground-muted" data-testid="review-recommendation-note">
        Decided by an operator (<span className="font-mono">{recommendation.decidedBy}</span>
        {recommendation.decidedAt === null ? '' : ` on ${recommendation.decidedAt.slice(0, 10)}`}).
        The nightly rule engine will not change it.
      </p>
    );
  }

  if (recommendation.kind !== null) {
    return (
      <p className="text-xs text-foreground-muted" data-testid="review-recommendation-note">
        A detector decided this: <span className="font-mono">{recommendation.kind}</span>
        {recommendation.score === null ? '' : ` at ${recommendation.score.toFixed(2)}`}. Shown here
        and never to a reader — a score beside somebody&rsquo;s name is an accusation.
      </p>
    );
  }

  return (
    <p className="text-xs text-foreground-subtle" data-testid="review-recommendation-note">
      Nothing has assessed this review.
    </p>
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
