/**
 * Response time, response rate and the Guaranteed standing (P93b · feature map
 * §21 row 4: "Response time & rate, quality score, guarantee").
 *
 * ## Unmeasured is drawn, never zero
 *
 * `computeResponseMetrics` withholds the rate and the median below
 * `services.metrics_rules.minLeads` (`enoughData: false`), and a withheld
 * figure is a dash and a sentence — a 0 % beside a business that has had two
 * leads is the most misleading number this screen could show (P85e).
 *
 * ## Nobody is Guaranteed until somebody decides what it takes
 *
 * `services.guarantee_rules` ships with **no default** (PRD §12 q524), so the
 * standing is `unconfigured` and the page says the programme has no rules yet —
 * not "you do not qualify", which would send a business chasing thresholds
 * that do not exist. When rules are written, every unmet one is named.
 *
 * The quality score (§21's "AI scoring") is `null` until a scorer exists
 * (q526), and is said to be.
 *
 * This screen decides nothing, so it draws no control (the P85f rule).
 */

import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { Panel, ReadNotice } from '@/components/panel';
import { QuotesHeader } from '@/components/quotes/quotes-header';
import { PermissionRequired } from '@/components/section';
import { can } from '@/lib/membership';
import { QUOTES_PERMISSION } from '@/lib/quotes-nav';
import { durationParts, percentOf } from '@/lib/quotes-view';
import { membership } from '@/lib/server/memberships';
import { serviceMetrics } from '@/lib/server/quotes';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('quotes');
  return { title: t('performance.heading') };
}

export default async function PerformancePage({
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

  const [t, read] = await Promise.all([getTranslations('quotes'), serviceMetrics(businessId)]);

  return (
    <div className="flex flex-col gap-6">
      <QuotesHeader
        businessId={businessId}
        permissions={mine.permissions}
        active="performance"
        done={query['done']}
      />
      {!read.ok ? (
        <Panel title={t('performance.heading')}>
          <ReadNotice reason={read.reason} />
        </Panel>
      ) : (
        <>
          <Panel
            title={t('performance.heading')}
            description={t('performance.hint', { days: read.data.windowDays })}
          >
            <dl className="grid gap-4 sm:grid-cols-3" data-testid="quotes-metrics">
              <Figure term={t('performance.leads')} testId="metric-leads">
                {String(read.data.leads)}
              </Figure>
              <Figure term={t('performance.rate')} testId="metric-rate">
                {percentOf(read.data.responseRate) === null
                  ? '—'
                  : t('performance.percent', { value: percentOf(read.data.responseRate) ?? 0 })}
              </Figure>
              <Figure term={t('performance.median')} testId="metric-median">
                {read.data.medianResponseMinutes === null
                  ? '—'
                  : duration(t, read.data.medianResponseMinutes)}
              </Figure>
            </dl>
            {read.data.enoughData ? (
              <p className="mt-4 text-sm text-foreground-muted">
                {t('performance.counted', {
                  counted: read.data.counted,
                  responded: read.data.responded,
                })}
              </p>
            ) : (
              <p className="mt-4 text-sm text-foreground-muted" data-testid="metrics-too-few">
                {t('performance.tooFew', { counted: read.data.counted })}
              </p>
            )}
          </Panel>

          <Panel title={t('performance.guaranteeHeading')}>
            <p className="text-sm" data-testid="guarantee" data-status={read.data.guarantee.status}>
              {t(`guarantee.${read.data.guarantee.status}`)}
            </p>
            {read.data.guarantee.unmet.length === 0 ? null : (
              <ul className="mt-2 list-disc pl-5 text-sm text-foreground-muted">
                {read.data.guarantee.unmet.map((unmet) => (
                  <li key={unmet}>{t(`unmet.${unmet}`)}</li>
                ))}
              </ul>
            )}
            <p className="mt-4 text-sm text-foreground-muted">
              {read.data.qualityScore === null
                ? t('performance.noScore')
                : t('performance.score', { value: Math.round(read.data.qualityScore * 100) })}
            </p>
          </Panel>
        </>
      )}
    </div>
  );
}

function duration(
  t: Awaited<ReturnType<typeof getTranslations<'quotes'>>>,
  minutes: number,
): string {
  const parts = durationParts(minutes);
  const words = [
    parts.days > 0 ? t('performance.days', { count: parts.days }) : null,
    parts.hours > 0 ? t('performance.hours', { count: parts.hours }) : null,
    parts.minutes > 0 ? t('performance.minutes', { count: parts.minutes }) : null,
  ].filter((word): word is string => word !== null);
  return words.length === 0 ? t('performance.underAMinute') : words.join(' ');
}

function Figure({
  term,
  testId,
  children,
}: {
  readonly term: string;
  readonly testId: string;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-sm text-foreground-muted">{term}</dt>
      <dd className="type-h3" data-testid={testId}>
        {children}
      </dd>
    </div>
  );
}
