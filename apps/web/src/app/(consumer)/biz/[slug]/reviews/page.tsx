/**
 * `/biz/:slug/reviews` — the reviews tab (`REV-1`, feature map §16).
 *
 * The list, the aggregate, the sort controls and — for a signed-in visitor —
 * the composer. All server-rendered: reviews are the content a directory is
 * read for, and the only parts that need a browser are the vote, the reply and
 * the report, which are the client components inside.
 *
 * ## `sort` and `offset` are URL parameters
 *
 * So a sorted page is a link. `REVIEW_SORTS` is validated rather than trusted —
 * a hand-edited `?sort=banana` falls back to the default instead of reaching
 * the API and being refused.
 */

import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { REVIEW_SORTS, type ReviewSort } from '@jeiger/contracts';

import { ReviewComposer } from '@/components/reviews/review-composer';
import { ReviewList } from '@/components/reviews/review-list';
import { myFlagsOf } from '@/lib/server/flags';
import { loadBusinessPage } from '@/lib/server/business-page';
import { csrfToken } from '@/lib/server/csrf';
import { myReview, reportReasons, reviewCriteria, reviews } from '@/lib/server/content';
import { cachedImages } from '@/lib/server/media';

export async function generateMetadata({
  params,
}: {
  readonly params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [data, t] = await Promise.all([loadBusinessPage(slug), getTranslations('business')]);

  return { title: `${t('tabs.reviews')} · ${data.business.name}` };
}

const PAGE_SIZE = 20;

export default async function BusinessReviewsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ slug: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ slug }, query] = await Promise.all([params, searchParams]);

  const data = await loadBusinessPage(slug);
  const basePath = `/biz/${data.business.slug}/reviews`;

  const sort = toSort(query['sort']);
  const offset = toOffset(query['offset']);
  // TASK-241g: the verified filter, offered only while the label is on.
  const verifiedOn = (await myFlagsOf(['reviews_verified_booking'])).reviews_verified_booking;
  const verifiedOnly = verifiedOn && query['verified'] === '1';

  const [csrf, page, mine, reasons, criteria] = await Promise.all([
    csrfToken(),
    reviews({
      entityType: 'business',
      entityId: data.business.id,
      sort,
      limit: PAGE_SIZE,
      offset,
      ...(verifiedOnly ? { verifiedOnly: true } : {}),
    }),
    // Only worth asking for a signed-in visitor; the endpoint needs a token and
    // answers 401 without one.
    data.signedIn ? myReview('business', data.business.id) : Promise.resolve(null),
    data.signedIn ? reportReasons('review') : Promise.resolve([]),
    // TASK-243h: the golf or bowling criteria this writer's bookings open.
    data.signedIn
      ? reviewCriteria('business', data.business.id)
      : Promise.resolve({ criteria: [], played: false }),
  ]);

  // Every photo on this page of reviews, resolved in one batch through the
  // shared `"use cache"` layer rather than per card.
  const images = await cachedImages(page.items.flatMap((review) => review.mediaIds));

  return (
    <div className="flex flex-col gap-6">
      {data.signedIn ? (
        <ReviewComposer
          csrf={csrf}
          entityType="business"
          entityId={data.business.id}
          existing={mine}
          returnTo={basePath}
          criteria={criteria}
        />
      ) : null}

      <ReviewList
        csrf={csrf}
        reviews={page.items}
        total={page.total}
        summary={data.summary}
        images={images}
        reportReasons={reasons}
        signedIn={data.signedIn}
        myReviewId={mine?.id ?? null}
        sort={sort}
        basePath={basePath}
        verifiedOnly={verifiedOn ? verifiedOnly : null}
        locale={data.locale}
      />
    </div>
  );
}

/** A hand-edited sort falls back rather than reaching the API to be refused. */
function toSort(value: string | string[] | undefined): ReviewSort {
  const first = Array.isArray(value) ? value[0] : value;
  return (REVIEW_SORTS as readonly string[]).includes(first ?? '')
    ? (first as ReviewSort)
    : 'default';
}

function toOffset(value: string | string[] | undefined): number {
  const first = Array.isArray(value) ? value[0] : value;
  const parsed = Number(first);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
}
