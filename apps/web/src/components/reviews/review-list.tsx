/**
 * A list of reviews with its aggregate and its sort controls (`REV-1`, feature
 * map §16).
 *
 * A server component: sorting and paging are URL parameters, so the list is
 * re-rendered on the server and stays a link. `ReviewCard` is the client half,
 * because voting and replying are writes.
 *
 * ## The aggregate may be withheld, and the count never is
 *
 * `VisibleAggregateSchema` answers `rating: null` below
 * `review.min_reviews_for_display` with an honest `reviewCount` beside it —
 * feature map §16's "minimum-threshold before display". `RatingStars` renders
 * that as a state of its own rather than as zero stars, and the histogram is
 * omitted for the same reason: a distribution over two reviews is noise
 * presented as data.
 *
 * ## Sorting is four links, not a `<select>` with an `onChange`
 *
 * `REVIEW_SORTS` is `default | recency | highest | lowest`. Each is a URL, so a
 * sorted list is shareable and the back button works — and it needs no
 * JavaScript, which matters because this is content rather than an application.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { chipVariants, cn, RatingStars } from '@jeiger/ui';
import { REVIEW_SORTS, type ReviewSort } from '@jeiger/contracts';

import { ReviewCard } from '@/components/reviews/review-card';
import type { ApiReportReason, ApiReview, ApiReviewSummary } from '@/lib/server/content';
import type { ResolvedImage } from '@/lib/server/media';
import { photoSafetyByKey } from '@/lib/server/photo-safety';
import { glassPanel } from '@/lib/glass';

export interface ReviewListProps {
  readonly csrf: string;
  readonly reviews: readonly ApiReview[];
  readonly total: number;
  readonly summary: ApiReviewSummary;
  readonly images: ReadonlyMap<string, ResolvedImage>;
  readonly reportReasons: readonly ApiReportReason[];
  readonly signedIn: boolean;
  /** The viewer's own review id, so their card offers editing rather than voting. */
  readonly myReviewId: string | null;
  readonly sort: ReviewSort;
  /** The path these links and the re-render target share. */
  /**
   * TASK-241g (`REV-4`): the "Verified bookings only" filter — `null` hides it
   * (the label is off); otherwise whether it is on. A choice, never a default.
   */
  readonly verifiedOnly?: boolean | null;
  readonly basePath: string;
  readonly locale: string;
}

export async function ReviewList({
  csrf,
  reviews,
  total,
  summary,
  images,
  reportReasons,
  signedIn,
  myReviewId,
  sort,
  basePath,
  verifiedOnly = null,
  locale,
}: ReviewListProps): Promise<React.JSX.Element> {
  const t = await getTranslations('reviews');

  /*
   * The controls under a covered review photograph (`MED-1`, P85a).
   *
   * Report and — on the viewer's own review — delete. No block: these items
   * hang off a **review**, and while the review names its author, blocking
   * somebody from under a photograph on a restaurant's page is a control
   * nobody asked for; §19's own surfaces are where a block belongs.
   *
   * `reportReasons` above is the catalogue for a **review**. A photo report
   * takes the `media` one, which `photoSafetyByKey` reads — and only when a
   * covered photograph is actually on the page.
   */
  const photoSafety = await photoSafetyByKey(
    reviews.flatMap((review) =>
      review.mediaIds
        .filter((id) => images.get(id)?.sensitive === true)
        .map((id) => ({
          key: id,
          mediaId: id,
          sensitive: true,
          canDelete: review.id === myReviewId,
          returnTo: basePath,
        })),
    ),
  );

  return (
    <section aria-labelledby="reviews-heading" className="flex flex-col gap-4">
      <h2 id="reviews-heading" className="type-h3">
        {t('heading', { count: total })}
      </h2>

      <div className="flex flex-wrap items-center gap-4">
        <RatingStars
          value={summary.aggregate.rating}
          count={summary.aggregate.reviewCount}
          emptyLabel={t('belowThreshold')}
          label={String(t.raw('ratingLabel'))}
        />
      </div>

      {summary.feedback.length === 0 ? null : (
        // Feature map §16's "what people liked / went wrong", counted over
        // published reviews. The keys come from a content catalogue that ships
        // empty, so this section simply does not appear until one is written.
        <ul className="flex flex-wrap gap-2">
          {summary.feedback.map((tally) => (
            <li
              key={`${tally.kind}:${tally.key}`}
              className={cn(
                'rounded-full border px-3 py-1 text-xs',
                tally.kind === 'liked' ? 'border-success text-success' : 'border-border',
              )}
            >
              {tally.key.replaceAll('_', ' ')} · {tally.count}
            </li>
          ))}
        </ul>
      )}

      <nav aria-label={t('sortLabel')}>
        <ul className="flex flex-wrap gap-2">
          {REVIEW_SORTS.map((option) => (
            <li key={option}>
              <Link
                href={reviewListHref(basePath, option, 0, verifiedOnly === true)}
                // `aria-current="true"` rather than `page`: these are four
                // views of one page, not four pages.
                aria-current={option === sort ? 'true' : undefined}
                className={chipVariants({ size: 'sm', selected: option === sort })}
              >
                {t(`sort.${option}`)}
              </Link>
            </li>
          ))}
        </ul>
        {verifiedOnly === null || verifiedOnly === undefined ? null : (
          <p className="mt-2">
            <Link
              href={reviewListHref(basePath, sort, 0, !verifiedOnly)}
              aria-current={verifiedOnly ? 'true' : undefined}
              className={chipVariants({ size: 'sm', selected: verifiedOnly })}
              data-testid="reviews-verified-only"
            >
              {t('verifiedOnly')}
            </Link>
          </p>
        )}
      </nav>

      {reviews.length === 0 ? (
        <p className={glassPanel('text-sm text-foreground-muted p-4')}>{t('none')}</p>
      ) : (
        <ul className="flex flex-col">
          {reviews.map((review) => (
            <li key={review.id}>
              <ReviewCard
                csrf={csrf}
                review={review}
                images={images}
                reportReasons={reportReasons}
                signedIn={signedIn}
                mine={review.id === myReviewId}
                returnTo={basePath}
                locale={locale}
                photoSafety={photoSafety}
              />
            </li>
          ))}
        </ul>
      )}

      {/*
        No infinite scroll here, deliberately: a review list is content somebody
        reads a page of, and an offset link can be sent to somebody else while a
        scroll position cannot.
      */}
      {total > reviews.length ? (
        <Link
          href={reviewListHref(basePath, sort, reviews.length, verifiedOnly === true)}
          className="self-center text-sm underline underline-offset-4"
        >
          {t('more')}
        </Link>
      ) : null}
    </section>
  );
}

/** A link to this list with a sort, an offset and the verified filter, and nothing else. */
export function reviewListHref(
  basePath: string,
  sort: ReviewSort,
  offset: number,
  verifiedOnly: boolean,
): string {
  const params = new URLSearchParams();
  if (sort !== 'default') params.set('sort', sort);
  if (offset > 0) params.set('offset', String(offset));
  if (verifiedOnly) params.set('verified', '1');
  const query = params.toString();
  return query === '' ? basePath : `${basePath}?${query}`;
}
