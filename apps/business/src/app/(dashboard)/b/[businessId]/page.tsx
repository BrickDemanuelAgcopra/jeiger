/**
 * The listing's overview.
 *
 * The one section with `permission: null` — every member sees it, including a
 * Billing Only member, because it shows the listing's own state and nothing a
 * permission gates. What it does *not* show is anything the viewer could not
 * reach from the sidebar: the product count is behind
 * `permission.product.manage`, the unanswered-lead count behind
 * `permission.inbox.manage`. A tile that read a section somebody cannot open
 * would be a number they can see and not explain.
 *
 * ## "Open now" is the shop's clock, not the viewer's
 *
 * `openState` comes from the hours engine, which resolves in
 * `businesses.timezone` — a shop is open by the clock on its own wall. A
 * dashboard that computed it in the viewer's zone would tell an owner on
 * holiday that their shop was shut.
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { glassFrames } from '@jeiger/ui';

import { glassAs } from '@/components/glass';
import { addSubmissionOf, NextSteps } from '@/components/onboarding/next-steps';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { can } from '@/lib/membership';
import { businessDetail, mySubmissions } from '@/lib/server/business';
import { inbox } from '@/lib/server/inbox';
import { membership } from '@/lib/server/memberships';
import { products } from '@/lib/server/products';
import { reviewSummary } from '@/lib/server/reviews';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('overview');
  return { title: t('title') };
}

export default async function OverviewPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const [mine, t] = await Promise.all([membership(businessId), getTranslations()]);
  if (mine === undefined) notFound();

  const mayManageProducts = can(mine, 'permission.product.manage');
  const mayWorkInbox = can(mine, 'permission.inbox.manage');

  const [detail, productPage, threads, summary, submissions] = await Promise.all([
    businessDetail(businessId),
    // Only read what this member may see — see the header.
    mayManageProducts ? products(businessId, { limit: 1 }) : Promise.resolve(undefined),
    mayWorkInbox ? inbox(businessId, { status: 'new', limit: 1 }) : Promise.resolve(undefined),
    reviewSummary(businessId),
    // The submission that made a not-yet-live listing, for its next steps.
    mine.status === 'published' ? Promise.resolve(undefined) : mySubmissions(),
  ]);

  return (
    <>
      <PageHeader title={mine.name} description={t('overview.title')} />

      {mine.status === 'published' ? null : (
        <output
          className={glassAs(glassFrames.strip, 'block px-4 py-3 text-sm text-foreground-muted')}
        >
          {t('overview.notLive')}
        </output>
      )}

      {/* TASK-266: a listing waiting for review says what happens next. */}
      {mine.status === 'pending' || mine.status === 'rejected' ? (
        <NextSteps
          businessId={businessId}
          status={mine.status}
          submission={
            submissions?.ok === true
              ? addSubmissionOf(submissions.data.items, businessId)
              : undefined
          }
          justAdded={query['added'] === '1'}
          resent={query['resent'] === '1' ? 'sent' : query['resent'] === '0' ? 'failed' : null}
        />
      ) : null}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        <Panel title={t('overview.hours')}>
          {detail.ok ? (
            <p className="type-h3">
              {detail.data.openState === null
                ? t('overview.unknownHours')
                : detail.data.openState.state === 'open'
                  ? t('overview.openNow')
                  : t('overview.closedNow')}
            </p>
          ) : (
            <ReadNotice reason={detail.reason} />
          )}
        </Panel>

        {mayManageProducts ? (
          <Panel title={t('overview.products')}>
            {productPage === undefined ? null : productPage.ok ? (
              <p className="type-h3">{productPage.data.total}</p>
            ) : (
              <ReadNotice reason={productPage.reason} />
            )}
          </Panel>
        ) : null}

        {mayWorkInbox ? (
          <Panel title={t('overview.unansweredLeads')}>
            {threads === undefined ? null : threads.ok ? (
              <p className="type-h3">{threads.data.total}</p>
            ) : (
              <ReadNotice reason={threads.reason} />
            )}
          </Panel>
        ) : null}

        <Panel title={t('overview.reviews')}>
          {summary.ok ? (
            <div className="space-y-1">
              <p className="type-h3">{summary.data.aggregate.reviewCount}</p>
              {/*
               * The average is withheld below `review.min_reviews_for_display`
               * and the count is not — so the two are rendered separately, and
               * the sentence says which rather than leaving a blank star row.
               */}
              {summary.data.aggregate.displayed && summary.data.aggregate.rating !== null ? (
                <p className="text-sm text-foreground-muted">
                  {summary.data.aggregate.rating.toFixed(1)} / 5
                </p>
              ) : (
                <EmptyNotice>{t('reviews.belowThreshold')}</EmptyNotice>
              )}
            </div>
          ) : (
            <ReadNotice reason={summary.reason} />
          )}
        </Panel>
      </div>
    </>
  );
}
