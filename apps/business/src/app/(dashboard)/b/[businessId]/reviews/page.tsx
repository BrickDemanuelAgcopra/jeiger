/**
 * Reviews of this listing, and the replies to them (`REV-1`, feature map §16).
 *
 * ## The average can be withheld while the count is not
 *
 * Below `review.min_reviews_for_display` the platform shows the count and hides
 * the average, because an average of two is a number that misleads. The screen
 * renders that as a sentence rather than a blank star row — "not enough reviews
 * yet" is the fact, and an empty control is a bug report.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { RatingStars } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReviewList } from '@/components/reviews/review-list';
import { can } from '@/lib/membership';
import { membership } from '@/lib/server/memberships';
import { reviewSummary, reviews } from '@/lib/server/reviews';

const EDIT = 'permission.business.edit';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reviews');
  return { title: t('title') };
}

export default async function ReviewsPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  const [mine, t] = await Promise.all([membership(businessId), getTranslations('reviews')]);
  if (mine === undefined) notFound();
  if (!can(mine, EDIT)) return <PermissionRequired permission={EDIT} />;

  const [summary, page] = await Promise.all([reviewSummary(businessId), reviews(businessId)]);

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />

      <Panel title={t('average')}>
        {summary.ok ? (
          <div className="space-y-2">
            <p className="text-sm text-foreground-muted">
              {t('count')}: {summary.data.aggregate.reviewCount}
            </p>
            {summary.data.aggregate.displayed && summary.data.aggregate.rating !== null ? (
              <RatingStars value={summary.data.aggregate.rating} />
            ) : (
              <EmptyNotice>{t('belowThreshold')}</EmptyNotice>
            )}
          </div>
        ) : (
          <ReadNotice reason={summary.reason} />
        )}
      </Panel>

      <Panel title={t('title')}>
        {page.ok ? (
          <ReviewList
            businessId={businessId}
            reviews={page.data.items}
            csrfField={<CsrfField />}
          />
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>
    </>
  );
}
