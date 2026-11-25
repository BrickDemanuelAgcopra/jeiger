'use client';

/**
 * One review, with its votes, replies and report control (`REV-1`, feature
 * map §16).
 *
 * ## "Useful" is not optimistic
 *
 * The API answers with the new count and this renders it. A vote the server
 * rejects — your own review, one you have already voted on — that appeared to
 * land is worse than a moment's delay, because the number then disagrees with
 * the next page load and nobody knows which was right.
 *
 * ## Replies are rendered, not threaded
 *
 * `ReviewResponse.replies` is "public replies, plus a private one addressed to
 * or written by the asking principal" — the API decides visibility, and a
 * private reply is between its author and the reviewer. This component renders
 * what it is given and marks the private ones, because a reviewer needs to know
 * that the owner's apology was sent only to them.
 *
 * ## `REV-2`'s split is shown where it is decided
 *
 * `recommended` is "true until a detector says otherwise; P85 owns the
 * detector". A non-recommended review is marked rather than hidden — the
 * feature map's own framing is "Recommended **vs** non-recommended", not
 * "removed" — and the list page is what separates them.
 */

import { useActionState, useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Badge, Button, Icon, RatingStars } from '@jeiger/ui';

import { replyToReview, reportReview, voteHelpful } from '@/actions/review.actions';
import type { ActionResult } from '@/actions/action-result';
import type { ApiReportReason, ApiReview } from '@/lib/server/content';
import type { ResolvedImage } from '@/lib/server/media';
import { SensitivePhoto, type PhotoSafety } from '@/components/media/sensitive-photo';
import { CsrfField, FormError } from '@/components/forms/form-parts';

export interface ReviewCardProps {
  readonly csrf: string;
  readonly review: ApiReview;
  /** Review photos, keyed by media id. */
  readonly images: ReadonlyMap<string, ResolvedImage>;
  /** The reasons an administrator has catalogued. Empty ships a free-text note. */
  readonly reportReasons: readonly ApiReportReason[];
  /** Whether anybody is signed in. Voting and reporting need an account. */
  readonly signedIn: boolean;
  /** This review is the viewer's own: no voting, no reporting, an edit link. */
  readonly mine: boolean;
  /** The path to re-render after a write. */
  readonly returnTo: string;
  readonly locale: string;
  /** What a covered photograph's controls need, by media id (`MED-1`, P85a). */
  readonly photoSafety?: ReadonlyMap<string, PhotoSafety>;
}

export function ReviewCard({
  csrf,
  review,
  images,
  reportReasons,
  signedIn,
  mine,
  returnTo,
  locale,
  photoSafety,
}: ReviewCardProps): React.JSX.Element {
  const t = useTranslations('reviews');
  const [reporting, setReporting] = useState(false);
  const [replying, setReplying] = useState(false);

  const [voteResult, voteAction, voting] = useActionState<
    ActionResult<{ helpfulCount: number }> | undefined,
    FormData
  >(voteHelpful, undefined);

  const helpfulCount = voteResult?.ok === true ? voteResult.data.helpfulCount : review.helpfulCount;
  const voted = voteResult?.ok === true ? true : review.votedHelpful;

  const photos = review.mediaIds
    .map((id) => {
      const image = images.get(id);
      return image === undefined ? undefined : { id, image };
    })
    .filter((entry): entry is { id: string; image: ResolvedImage } => entry !== undefined);

  return (
    <article className="flex flex-col gap-3 border-b border-border py-4 last:border-b-0">
      <div className="flex flex-wrap items-center gap-3">
        <RatingStars
          value={review.rating}
          emptyLabel={t('noRating')}
          label={String(t.raw('ratingLabel'))}
        />
        <time dateTime={review.createdAt} className="text-xs text-foreground-muted">
          {new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
            new Date(review.createdAt),
          )}
        </time>
        {review.editedAt === null ? null : (
          <span className="text-xs text-foreground-subtle">{t('edited')}</span>
        )}
        {/* TASK-241g (`REV-4`): booked here through JEIGER, and the booking ended. */}
        {review.verifiedBooking === true ? (
          <Badge tone="success" size="sm" data-testid="review-verified-booking">
            {t('verifiedBooking')}
          </Badge>
        ) : null}
        {review.recommended ? null : (
          <Badge tone="glass" size="sm">
            {t('notRecommended')}
          </Badge>
        )}
      </div>

      {/* TASK-243h: the golf or bowling criteria the writer rated. */}
      {review.criteria === undefined || review.criteria.length === 0 ? null : (
        <dl
          className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3"
          data-testid="review-criteria-rated"
        >
          {review.criteria.map((rated) => (
            <div key={rated.key} className="flex justify-between gap-2">
              <dt className="text-foreground-muted">{t(`criteria.names.${rated.key}`)}</dt>
              <dd className="font-medium">{rated.rating}</dd>
            </div>
          ))}
        </dl>
      )}

      {review.text === null ? null : (
        // Plain text, rendered through React and therefore escaped. `REV-1`
        // reviews are not rich text, so nothing here goes near
        // `dangerouslySetInnerHTML` — and `whitespace-pre-line` is what keeps a
        // reviewer's paragraph breaks without admitting markup.
        <p className="whitespace-pre-line text-sm">{review.text}</p>
      )}

      {photos.length === 0 ? null : (
        <ul className="flex flex-wrap gap-2">
          {photos.map((photo) => (
            <li key={photo.id}>
              <SensitivePhoto
                sensitive={photo.image.sensitive}
                previewUrl={photo.image.previewUrl}
                safety={photoSafety?.get(photo.id)}
                className="size-24 rounded-md"
              >
                <img
                  src={photo.image.url}
                  srcSet={photo.image.srcSet}
                  // A fixed 96-pixel square; `2x` covers a dense display.
                  sizes="96px"
                  alt=""
                  width={photo.image.width}
                  height={photo.image.height}
                  loading="lazy"
                  decoding="async"
                  className="size-24 rounded-md object-cover"
                />
              </SensitivePhoto>
            </li>
          ))}
        </ul>
      )}

      {review.feedback.length === 0 ? null : (
        // Feature map §16's "what people liked / went wrong". The keys come
        // from a content catalogue that ships empty, so this is rendered from
        // whatever an administrator wrote rather than from a fixed list.
        <ul className="flex flex-wrap gap-1.5">
          {review.feedback.map((tag) => (
            <li key={`${tag.kind}:${tag.key}`}>
              <Badge tone={tag.kind === 'liked' ? 'solid' : 'glass'} size="sm">
                {tag.key.replaceAll('_', ' ')}
              </Badge>
            </li>
          ))}
        </ul>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {mine || !signedIn ? (
          // A count with no control: the number is still information, and
          // offering a button that would be refused is not.
          <span className="text-xs text-foreground-muted">
            {t('helpfulCount', { count: helpfulCount })}
          </span>
        ) : (
          <form action={voteAction}>
            <CsrfField token={csrf} />
            <input type="hidden" name="reviewId" value={review.id} />
            <input type="hidden" name="helpful" value={voted ? 'false' : 'true'} />
            <Button
              type="submit"
              size="sm"
              variant={voted ? 'primary' : 'secondary'}
              aria-pressed={voted}
              loading={voting}
            >
              <Icon name="thumbs-up" className="size-4" />
              {t('helpful', { count: helpfulCount })}
            </Button>
          </form>
        )}

        {mine || !signedIn ? null : (
          <Button type="button" size="sm" variant="ghost" onClick={() => setReporting((on) => !on)}>
            <Icon name="flag" className="size-4" />
            {t('report')}
          </Button>
        )}

        {mine ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setReplying((on) => !on)}
            aria-expanded={replying}
          >
            <Icon name="reply" className="size-4" />
            {t('reply')}
          </Button>
        ) : null}
      </div>

      <FormError result={voteResult} />

      {review.replies.length === 0 ? null : (
        <ul className="flex flex-col gap-2 border-l-2 border-border pl-4">
          {review.replies.map((reply) => (
            <li key={reply.id} className="flex flex-col gap-1">
              <p className="flex items-center gap-2 text-xs text-foreground-muted">
                {t('replyFrom')}
                {reply.visibility === 'private' ? (
                  <Badge tone="glass" size="sm">
                    <Icon name="lock" className="size-3" />
                    {t('privateReply')}
                  </Badge>
                ) : null}
              </p>
              <p className="whitespace-pre-line text-sm">{reply.body}</p>
            </li>
          ))}
        </ul>
      )}

      {replying ? (
        <ReplyForm
          csrf={csrf}
          reviewId={review.id}
          returnTo={returnTo}
          onDone={() => setReplying(false)}
        />
      ) : null}

      {reporting ? (
        <ReportForm
          csrf={csrf}
          reviewId={review.id}
          reasons={reportReasons}
          onDone={() => setReporting(false)}
        />
      ) : null}
    </article>
  );
}

function ReplyForm({
  csrf,
  reviewId,
  returnTo,
  onDone,
}: {
  readonly csrf: string;
  readonly reviewId: string;
  readonly returnTo: string;
  readonly onDone: () => void;
}): React.JSX.Element {
  const t = useTranslations('reviews');
  const bodyId = useId();

  /*
   * The close happens inside the action, which is the event that caused it —
   * not in an effect on its result, which would be a cascading render, and not
   * during render, which would be a state update in another component's render.
   */
  const [result, formAction, pending] = useActionState(
    async (previous: Awaited<ReturnType<typeof replyToReview>> | undefined, form: FormData) => {
      const outcome = await replyToReview(previous, form);
      if (outcome.ok) onDone();
      return outcome;
    },
    undefined,
  );

  return (
    <form action={formAction} className="flex flex-col gap-2 rounded-md bg-surface-muted p-3">
      <CsrfField token={csrf} />
      <input type="hidden" name="reviewId" value={reviewId} />
      <input type="hidden" name="returnTo" value={returnTo} />
      {/*
        Public, always, on this surface. A private reply is the *business's*
        affordance — "a private one addressed to or written by the asking
        principal" — and belongs to `apps/business` (P33), which knows who the
        addressee is.
      */}
      <input type="hidden" name="visibility" value="public" />

      <label htmlFor={bodyId} className="text-sm font-medium">
        {t('replyLabel')}
      </label>
      <textarea
        id={bodyId}
        name="body"
        required
        rows={3}
        maxLength={5_000}
        className="rounded-md border border-border bg-surface px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />

      <FormError result={result} />

      <div className="flex gap-2">
        <Button type="submit" size="sm" loading={pending}>
          {t('sendReply')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}

function ReportForm({
  csrf,
  reviewId,
  reasons,
  onDone,
}: {
  readonly csrf: string;
  readonly reviewId: string;
  readonly reasons: readonly ApiReportReason[];
  readonly onDone: () => void;
}): React.JSX.Element {
  const t = useTranslations('reviews');
  const reasonId = useId();
  const detailId = useId();

  const [result, formAction, pending] = useActionState(
    async (previous: Awaited<ReturnType<typeof reportReview>> | undefined, form: FormData) => {
      const outcome = await reportReview(previous, form);
      if (outcome.ok) onDone();
      return outcome;
    },
    undefined,
  );

  return (
    <form action={formAction} className="flex flex-col gap-2 rounded-md bg-surface-muted p-3">
      <CsrfField token={csrf} />
      <input type="hidden" name="reviewId" value={reviewId} />

      <label htmlFor={reasonId} className="text-sm font-medium">
        {t('reportReason')}
      </label>
      {/*
        `report_reasons` ships empty — no design document names one — so a
        deployment that has not written them gets a free-text field rather than
        an empty `<select>` that cannot be submitted.
      */}
      {reasons.length === 0 ? (
        <input
          id={reasonId}
          name="reason"
          required
          maxLength={100}
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        />
      ) : (
        <select
          id={reasonId}
          name="reason"
          required
          className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
        >
          {reasons.map((reason) => (
            <option key={reason.key} value={reason.key}>
              {reason.label}
            </option>
          ))}
        </select>
      )}

      <label htmlFor={detailId} className="text-sm font-medium">
        {t('reportDetail')}
      </label>
      <textarea
        id={detailId}
        name="detail"
        rows={2}
        maxLength={2_000}
        className="rounded-md border border-border bg-surface px-3 py-2 text-sm"
      />

      <FormError result={result} />

      <div className="flex gap-2">
        <Button type="submit" size="sm" variant="danger" loading={pending}>
          {t('sendReport')}
        </Button>
        <Button type="button" size="sm" variant="ghost" onClick={onDone}>
          {t('cancel')}
        </Button>
      </div>
    </form>
  );
}
