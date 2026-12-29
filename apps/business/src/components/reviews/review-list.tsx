'use client';

/**
 * Reviews of this listing, and the reply form under each (`REV-1`, feature map
 * §16's "Public reply / private reply").
 *
 * ## The visibility choice has no default
 *
 * A reply that went out publicly because a `<select>` opened on "public" is the
 * mistake the whole field exists to prevent, so the radio group starts
 * unselected and the schema refuses an absent choice. Each option carries what
 * it means — "everyone reading the review sees this" against "only the person
 * who wrote it" — because the words *public* and *private* alone are not enough
 * at the moment somebody is annoyed and typing.
 *
 * ## A reply cannot change its audience later
 *
 * `ReviewReplyUpdateSchema` carries only a body, so editing keeps the
 * visibility. A private apology that became public a week later is a betrayal
 * with a button, and the API is the thing that makes it impossible.
 */

import { useActionState, useState } from 'react';
import { useTranslations, useFormatter } from 'next-intl';
import type { Review } from '@jeiger/contracts';
import { Badge, Button, RadioGroup, RatingStars } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { draftReviewReplyAction, replyToReviewAction } from '@/actions/review.actions';
import { FormMessage } from '@/components/form-message';
import { EmptyNotice } from '@/components/panel';

export function ReviewList({
  businessId,
  reviews,
  csrfField,
}: {
  readonly businessId: string;
  readonly reviews: readonly Review[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reviews');
  const format = useFormatter();

  if (reviews.length === 0) return <EmptyNotice>{t('empty')}</EmptyNotice>;

  return (
    <ul className="space-y-6">
      {reviews.map((review) => (
        <li key={review.id} className="space-y-3 border-b border-border pb-6 last:border-0">
          <div className="flex flex-wrap items-center gap-3">
            <RatingStars value={review.rating} />
            <span className="text-xs text-foreground-subtle">
              {format.dateTime(new Date(review.createdAt), 'short')}
            </span>
          </div>

          {review.text === null ? null : (
            <p className="max-w-3xl whitespace-pre-wrap text-sm">{review.text}</p>
          )}

          {review.replies.length === 0 ? null : (
            <ul className="space-y-2 border-l-2 border-border pl-3">
              {review.replies.map((reply) => (
                <li key={reply.id} className="text-sm">
                  <Badge size="sm" tone={reply.visibility === 'public' ? 'neutral' : 'uv'}>
                    {reply.visibility === 'public' ? t('replyPublic') : t('replyPrivate')}
                  </Badge>
                  <p className="mt-1 whitespace-pre-wrap">{reply.body}</p>
                </li>
              ))}
            </ul>
          )}

          <ReplyForm businessId={businessId} reviewId={review.id} csrfField={csrfField} />
        </li>
      ))}
    </ul>
  );
}

function ReplyForm({
  businessId,
  reviewId,
  csrfField,
}: {
  readonly businessId: string;
  readonly reviewId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('reviews');
  // TASK-333: a draft fills the box; posting, and choosing who sees it, stays with the person.
  const [body, setBody] = useState('');
  const [state, action, pending] = useActionState<
    ActionResult<{ replyId: string }> | undefined,
    FormData
  >(async (previous, form) => {
    const result = await replyToReviewAction(previous, form);
    // The box is controlled (a draft fills it), so a posted reply clears it here.
    if (result.ok) setBody('');
    return result;
  }, IDLE);
  const [drafted, askDraft, drafting] = useActionState<
    ActionResult<{ draft: string }> | undefined,
    FormData
  >(async (previous, form) => {
    const result = await draftReviewReplyAction(previous, form);
    if (result.ok) setBody(result.data.draft);
    return result;
  }, IDLE);

  return (
    <div className="max-w-3xl space-y-3">
      <form action={askDraft} className="space-y-2" data-testid="review-reply-draft-form">
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="reviewId" value={reviewId} />
        <Button type="submit" variant="secondary" loading={drafting}>
          {t('draftWithAi')}
        </Button>
        <p className="text-sm text-foreground-muted">{t('draftHint')}</p>
        <FormMessage state={drafted} success={t('draftReady')} />
      </form>
      <form action={action} className="space-y-3">
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="reviewId" value={reviewId} />

        <label className="block space-y-1.5">
          <span className="type-label block">{t('reply')}</span>
          <textarea
            name="body"
            rows={3}
            required
            value={body}
            onChange={(event) => setBody(event.target.value)}
            className="w-full rounded-md border border-border bg-surface px-3 py-2 text-sm"
          />
        </label>

        {/*
         * No `defaultValue`. See the header: the choice is the point, and a
         * default is how a private note becomes a public one.
         */}
        <RadioGroup
          name="visibility"
          aria-label={t('reply')}
          layout="row"
          options={[
            { value: 'public', label: t('replyPublic'), description: t('replyPublicHint') },
            { value: 'private', label: t('replyPrivate'), description: t('replyPrivateHint') },
          ]}
        />

        <FormMessage state={state} success={t('replied')} />
        <Button type="submit" size="sm" loading={pending}>
          {t('reply')}
        </Button>
      </form>
    </div>
  );
}
