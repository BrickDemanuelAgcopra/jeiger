/**
 * The day's review, on the home page (`REV-2`, feature map §16 row 4; P85c's
 * `GET /reviews/review-of-the-day`).
 *
 * ## It prints no score, ever
 *
 * `ReviewOfTheDay.score` is `null` whenever the seeded draw decided — which is
 * the shipped state, because every `review.review_of_the_day` weight is zero —
 * and the contract says so in the return type precisely to stop a surface
 * claiming a ranking nobody configured. When a weight *is* set the score is a
 * number between zero and one that means nothing to a reader, so this shows it
 * in neither case: an unweighted pick is "a good review", not "the best
 * review", and the copy says the first.
 *
 * ## A rating with no words is not the day's review
 *
 * `REV-1` reviews may be a star rating alone (`text` is nullable). One of
 * those as a Review of the Day is an empty box with a link under it, so the
 * band renders nothing rather than that. The pool is the nightly pass's
 * business — `review.review_of_the_day.minLength` already defaults to 200
 * characters — and this is the reader refusing to draw something it cannot
 * draw, not a second filter.
 *
 * ## No author, and no photographs
 *
 * `ReviewSchema` carries a `userId` and no display name, and resolving one
 * would be a profile read per home-page visit for a line of attribution
 * nobody asked for. The photographs are the same trade plus `MED-1`'s cover to
 * honour; the listing's own reviews tab is where both belong.
 */

import Link from 'next/link';
import { getLocale, getTranslations } from 'next-intl/server';
import { RatingStars } from '@jeiger/ui';
import type { ReviewOfTheDay as ReviewOfTheDayPick } from '@jeiger/contracts';

import { reviewEntityHref } from '@/lib/review-links';
import { glassPanel } from '@/lib/glass';

/** How much of the review the band shows before it stops being a band. */
const EXCERPT_LENGTH = 320;

export async function ReviewOfTheDayBand({
  pick,
}: {
  readonly pick: ReviewOfTheDayPick;
}): Promise<React.JSX.Element | null> {
  const [t, locale] = await Promise.all([getTranslations('reviews.ofTheDay'), getLocale()]);

  const text = pick.review.text;
  if (text === null || text.trim().length === 0) return null;

  const href = reviewEntityHref(pick.review.entityType, pick.review.entityId);
  const excerpt =
    text.length <= EXCERPT_LENGTH ? text : `${text.slice(0, EXCERPT_LENGTH).trimEnd()}…`;

  return (
    <section
      aria-labelledby="review-of-the-day-heading"
      data-testid="review-of-the-day"
      className={glassPanel('flex flex-col gap-3 p-4')}
    >
      <h2 id="review-of-the-day-heading" className="type-h3">
        {t('heading')}
      </h2>

      <div className="flex flex-wrap items-center gap-3">
        <RatingStars
          value={pick.review.rating}
          emptyLabel={t('noRating')}
          label={String(t.raw('ratingLabel'))}
        />
        <time dateTime={pick.review.createdAt} className="text-xs text-foreground-muted">
          {new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
            new Date(pick.review.createdAt),
          )}
        </time>
      </div>

      {/*
        Plain text through React, and therefore escaped. `REV-1` reviews are
        not rich text, so nothing here goes near `dangerouslySetInnerHTML`.
      */}
      <blockquote className="whitespace-pre-line text-sm">{excerpt}</blockquote>

      {href === null ? null : (
        <Link href={href} className="self-start text-sm underline underline-offset-4">
          {t(`readMore.${pick.review.entityType}`)}
        </Link>
      )}
    </section>
  );
}
