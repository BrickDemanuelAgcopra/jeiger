/**
 * The AI Receptionist's figures (P99c · `AIP-1`; feature map §23 "call
 * analytics"; `GET …/receptionist/analytics`, P99a): calls and minutes over the
 * last 7, 30 or 90 days, and how many came to each outcome.
 *
 * A share of no calls is a dash, never 0 % (P89b: unmeasured is drawn, not
 * zero). `?days=` is narrowed to the three ranges offered; anything else is the
 * API's own default, 30. The platform-wide figures (§34 `receptionist.calls`,
 * `.call_minutes`) are the Analytics section's, not this page's.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { cn } from '@jeiger/ui';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { ReceptionistTabs } from '@/components/receptionist/receptionist-tabs';
import { PermissionRequired } from '@/components/section';
import { DataTable, Dash } from '@/components/table';
import { can } from '@/lib/membership';
import {
  ANALYTICS_RANGES,
  RECEPTIONIST_PERMISSION,
  analyticsRangeOf,
  callListHref,
  outcomeRows,
  receptionistPath,
} from '@/lib/receptionist';
import { membership } from '@/lib/server/memberships';
import { receptionistAnalytics } from '@/lib/server/receptionist';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('receptionist');
  return { title: t('tabs.analytics') };
}

export default async function ReceptionistAnalyticsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, raw, t, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('receptionist'),
    getFormatter(),
  ]);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, RECEPTIONIST_PERMISSION)) {
    return <PermissionRequired permission={RECEPTIONIST_PERMISSION} />;
  }

  const days = analyticsRangeOf(raw['days']);
  const figures = await receptionistAnalytics(businessId, days);

  return (
    <>
      <PageHeader title={t('title')} description={t('analytics.subtitle')} />
      <ReceptionistTabs businessId={businessId} active="analytics" />

      <nav aria-label={t('analytics.rangeLabel')}>
        <ul className="flex flex-wrap gap-2 text-sm">
          {ANALYTICS_RANGES.map((range) => (
            <li key={range}>
              <Link
                href={`${receptionistPath(businessId, 'analytics')}?days=${String(range)}` as Route}
                prefetch={false}
                aria-current={range === days ? 'page' : undefined}
                data-testid={`analytics-range-${String(range)}`}
                className={cn(
                  'rounded-full border px-3 py-1',
                  range === days
                    ? 'border-primary text-foreground'
                    : 'border-border text-foreground-muted hover:text-foreground',
                )}
              >
                {t('analytics.range', { days: range })}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <Panel title={t('analytics.heading', { days })} description={t('analytics.hint')}>
        {!figures.ok ? (
          <ReadNotice reason={figures.reason} />
        ) : (
          <div className="space-y-4">
            <dl className="flex flex-wrap gap-8" data-testid="receptionist-totals">
              <div>
                <dt className="text-sm text-foreground-muted">{t('analytics.calls')}</dt>
                <dd className="type-h3" data-testid="receptionist-total-calls">
                  {format.number(figures.data.calls)}
                </dd>
              </div>
              <div>
                <dt className="text-sm text-foreground-muted">{t('analytics.minutes')}</dt>
                <dd className="type-h3" data-testid="receptionist-total-minutes">
                  {format.number(figures.data.minutes)}
                </dd>
              </div>
            </dl>
            <DataTable
              caption={t('analytics.byOutcome')}
              empty={t('analytics.empty')}
              columns={[
                { key: 'outcome', header: t('calls.outcome') },
                { key: 'calls', header: t('analytics.calls') },
                { key: 'share', header: t('analytics.share') },
              ]}
              rows={outcomeRows(figures.data).map((row) => ({
                key: row.outcome,
                cells: {
                  outcome: (
                    <Link
                      href={callListHref(businessId, { outcome: row.outcome }) as Route}
                      prefetch={false}
                      className="text-link underline underline-offset-2"
                    >
                      {t(`outcomes.${row.outcome}`)}
                    </Link>
                  ),
                  calls: (
                    <span data-testid={`analytics-outcome-${row.outcome}`}>
                      {format.number(row.calls)}
                    </span>
                  ),
                  share:
                    row.share === null ? (
                      <Dash />
                    ) : (
                      format.number(row.share, { style: 'percent', maximumFractionDigits: 0 })
                    ),
                },
              }))}
            />
            {figures.data.calls === 0 ? (
              <p className="text-sm text-foreground-muted">{t('analytics.noCalls')}</p>
            ) : null}
          </div>
        )}
      </Panel>
    </>
  );
}
