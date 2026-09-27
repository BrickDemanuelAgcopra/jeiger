/**
 * Nearby Jobs (P93b · feature map §21 row 2: "send to one / multiple
 * businesses (Nearby Jobs)").
 *
 * Projects near this listing, filed under its categories, whose owners let
 * nearby businesses find them — with no answers, no photos and no person
 * (`NearbyJobSchema`). Claiming one asks for its lead; the API re-checks every
 * condition under the project lock and refuses `nearby_full` once the project
 * has taken its Nearby leads.
 *
 * ## An empty list has three different reasons
 *
 * The API answers `[]` while Nearby Jobs is off and while the listing has no
 * pin, as well as when nothing is near. Those are three different remedies, so
 * the page reads the settings and the listing and says which one it is, rather
 * than one "no jobs" that would have somebody wait for jobs that cannot come.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { formatMoney } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { QuotesHeader } from '@/components/quotes/quotes-header';
import { ClaimJob } from '@/components/quotes/row-actions';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { can } from '@/lib/membership';
import { QUOTES_PERMISSION, quotesTabPath } from '@/lib/quotes-nav';
import { businessDetail } from '@/lib/server/business';
import { membership } from '@/lib/server/memberships';
import { nearbyJobs, serviceSettings } from '@/lib/server/quotes';
import { businessCategories } from '@/lib/server/taxonomy';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('quotes');
  return { title: t('nearby.heading') };
}

export default async function NearbyJobsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query] = await Promise.all([params, searchParams]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, QUOTES_PERMISSION)) return <PermissionRequired permission={QUOTES_PERMISSION} />;

  const [t, format, locale, jobs, settings, detail, categories] = await Promise.all([
    getTranslations('quotes'),
    getFormatter(),
    getLocale(),
    nearbyJobs(businessId),
    serviceSettings(businessId),
    businessDetail(businessId),
    businessCategories(),
  ]);
  const names = new Map(
    (categories.ok ? categories.data : []).map((category) => [category.id, category.name]),
  );
  const csrf = <CsrfField />;

  const off = settings.ok && !settings.data.nearbyJobs;
  const noPin =
    detail.ok && (detail.data.coordinates === null || detail.data.coordinates === undefined);

  let empty: React.ReactNode = t('nearby.empty');
  if (off) {
    empty = (
      <span data-testid="nearby-off">
        {t('nearby.off')}{' '}
        <Link
          href={quotesTabPath(businessId, 'settings') as Route}
          className="text-link underline underline-offset-2"
        >
          {t('nearby.offLink')}
        </Link>
      </span>
    );
  } else if (noPin) {
    empty = <span data-testid="nearby-no-pin">{t('nearby.noPin')}</span>;
  }

  return (
    <div className="flex flex-col gap-6">
      <QuotesHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="nearby"
        done={query['done']}
      />
      <Panel title={t('nearby.heading')} description={t('nearby.hint')}>
        {!jobs.ok ? (
          <ReadNotice reason={jobs.reason} />
        ) : jobs.data.length === 0 ? (
          <EmptyNotice>{empty}</EmptyNotice>
        ) : (
          <DataTable
            caption={t('nearby.heading')}
            empty={empty}
            columns={[
              { key: 'project', header: t('leads.project') },
              { key: 'category', header: t('leads.category') },
              { key: 'where', header: t('leads.where') },
              { key: 'distance', header: t('nearby.distance'), numeric: true },
              { key: 'budget', header: t('lead.budget') },
              { key: 'remaining', header: t('nearby.remaining'), numeric: true },
              { key: 'claim', header: '' },
            ]}
            rows={jobs.data.map((job) => ({
              key: job.projectId,
              cells: {
                project: (
                  <span className="flex flex-col">
                    <span className="font-medium">{job.title}</span>
                    <span className="line-clamp-2 text-foreground-muted">{job.description}</span>
                  </span>
                ),
                category: names.get(job.categoryId) ?? '—',
                where: job.locationLabel,
                distance: t('nearby.km', {
                  km: format.number(job.distanceKm, { maximumFractionDigits: 1 }),
                }),
                budget:
                  job.budget === null
                    ? '—'
                    : [job.budget.minMinor, job.budget.maxMinor]
                        .map((minor) =>
                          minor === null
                            ? '…'
                            : formatMoney(minor, job.budget?.currency ?? 'GBP', locale),
                        )
                        .join(' – '),
                remaining: job.leadsRemaining,
                claim: (
                  <ClaimJob businessId={businessId} projectId={job.projectId} csrfField={csrf} />
                ),
              },
            }))}
          />
        )}
      </Panel>
    </div>
  );
}
