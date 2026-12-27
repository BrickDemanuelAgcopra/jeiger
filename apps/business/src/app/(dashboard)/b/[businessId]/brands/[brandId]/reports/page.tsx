/**
 * A brand's reports (TASK-107f · `MON-4`; P107b's `…/brands/:brandId/revenue`,
 * ADR-170 §5; P107i's `…/rev-share`, ADR-171).
 *
 * - **Revenue** — every `transactions` row attributed to the brand over a
 *   window of whole UTC days (its members' payments wherever made, and its
 *   storefront's guests'), by stream and currency, GMV beside JEIGER's net; a
 *   refund counts against the brand of the charge it returns. A window the API
 *   would refuse (reversed, over 366 days) is said and never sent.
 * - **Your share** — the operator's share of JEIGER's fee on each charge,
 *   reversed with each refund; per currency what is payable, still held and
 *   the minimum; whether this business has a payable Connect account (a link
 *   to Billing when not); and each payout with the entries it claimed. While
 *   JEIGER has set no hold (`holdDays: null`) nothing is paid, and the page
 *   says so (PRD §12 q1182).
 *
 * Read on any brand state: a suspended or retired brand's operator is still
 * owed what it earned.
 */

import type { Metadata, Route } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getLocale, getTranslations } from 'next-intl/server';
import { Badge, Button, formatMoney } from '@jeiger/ui';

import { BrandsHeader } from '@/components/brands/brands-header';
import { EmptyNotice, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import {
  BRANDS_PERMISSION,
  BRAND_REVENUE_MAX_DAYS,
  PAYOUT_TONES,
  brandPath,
  brandReportsPath,
  brandsPath,
  isId,
  payoutAccountPath,
  payoutErrorKey,
  revenueWindowOf,
} from '@/lib/brands-view';
import { cursorOf } from '@/lib/certified-view';
import { can } from '@/lib/membership';
import { operatedBrand, operatedBrandRevShare, operatedBrandRevenue } from '@/lib/server/brands';
import { membership } from '@/lib/server/memberships';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('brands');
  return { title: t('reports.title') };
}

const LINK = 'text-link underline underline-offset-2';
const DATE_BOX =
  'h-10 rounded-md border border-border bg-surface px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';

export default async function BrandReportsPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string; brandId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId, brandId: rawBrandId }, query] = await Promise.all([params, searchParams]);
  const brandId = decodeURIComponent(rawBrandId);
  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, BRANDS_PERMISSION)) return <PermissionRequired permission={BRANDS_PERMISSION} />;

  const t = await getTranslations('brands');
  if (!isId(brandId)) {
    return (
      <div className="flex flex-col gap-6">
        <BrandsHeader
          title={t('reports.title')}
          back={{ href: brandsPath(businessId), label: t('back') }}
        />
        <EmptyNotice>
          <span data-testid="brand-missing">{t('brand.missing')}</span>
        </EmptyNotice>
      </div>
    );
  }

  const window = revenueWindowOf(query, new Date());
  const after = cursorOf(query['after']);
  const [brand, format, locale, revenue, share] = await Promise.all([
    operatedBrand(businessId, brandId),
    getFormatter(),
    getLocale(),
    window.ok ? operatedBrandRevenue(businessId, brandId, window) : Promise.resolve(undefined),
    operatedBrandRevShare(businessId, brandId, after),
  ]);
  const back = { href: brandPath(businessId, brandId), label: t('reports.back') };
  if (!brand.ok) {
    return (
      <div className="flex flex-col gap-6">
        <BrandsHeader
          title={t('reports.title')}
          back={{ href: brandsPath(businessId), label: t('back') }}
        />
        {brand.reason === 'not_found' ? (
          <EmptyNotice>
            <span data-testid="brand-missing">{t('brand.missing')}</span>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={brand.reason} />
        )}
      </div>
    );
  }

  const day = (iso: string): string => format.dateTime(new Date(iso), { dateStyle: 'medium' });
  const money = (minor: number, currency: string): string => formatMoney(minor, currency, locale);
  const reportsPath = brandReportsPath(businessId, brandId);
  const windowQuery = `from=${encodeURIComponent(window.fromDay)}&to=${encodeURIComponent(window.toDay)}`;

  return (
    <div className="flex flex-col gap-6">
      <BrandsHeader
        title={t('reports.heading', { brand: brand.data.name })}
        description={t('reports.subtitle')}
        back={back}
      />

      <Panel title={t('revenue.heading')} description={t('revenue.hint')}>
        <div className="flex flex-col gap-4">
          <form
            method="get"
            action={reportsPath}
            aria-label={t('revenue.windowLabel')}
            className="flex flex-wrap items-end gap-3"
            data-testid="brand-revenue-window"
          >
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">{t('revenue.from')}</span>
              <input
                type="date"
                name="from"
                defaultValue={window.fromDay}
                className={DATE_BOX}
                data-testid="brand-revenue-from"
              />
            </label>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">{t('revenue.to')}</span>
              <input
                type="date"
                name="to"
                defaultValue={window.toDay}
                className={DATE_BOX}
                data-testid="brand-revenue-to"
              />
            </label>
            <Button type="submit" size="md" variant="secondary" data-testid="brand-revenue-show">
              {t('revenue.show')}
            </Button>
          </form>
          {!window.ok ? (
            <p role="alert" className="text-sm text-danger" data-testid="brand-revenue-problem">
              {t(`revenue.problems.${window.problem}`, { days: BRAND_REVENUE_MAX_DAYS })}
            </p>
          ) : revenue === undefined || !revenue.ok ? (
            <ReadNotice reason={revenue?.reason ?? 'unavailable'} />
          ) : (
            <DataTable
              caption={t('revenue.heading')}
              empty={t('revenue.empty')}
              columns={[
                { key: 'stream', header: t('revenue.columns.stream') },
                { key: 'count', header: t('revenue.columns.count'), numeric: true },
                { key: 'gross', header: t('revenue.columns.gross'), numeric: true },
                { key: 'net', header: t('revenue.columns.net'), numeric: true },
                { key: 'refunded', header: t('revenue.columns.refunded'), numeric: true },
                { key: 'chargedBack', header: t('revenue.columns.chargedBack'), numeric: true },
              ]}
              rows={revenue.data.items.map((bucket) => ({
                key: `${bucket.key}-${bucket.currency}`,
                cells: {
                  stream:
                    bucket.key === 'unattributed' ? (
                      t('revenue.unattributed')
                    ) : (
                      <code data-testid={`brand-revenue-stream-${bucket.key}-${bucket.currency}`}>
                        {bucket.key}
                      </code>
                    ),
                  count: format.number(bucket.count),
                  gross: (
                    <span data-testid={`brand-revenue-gross-${bucket.key}-${bucket.currency}`}>
                      {money(bucket.gross, bucket.currency)}
                    </span>
                  ),
                  net: (
                    <span data-testid={`brand-revenue-net-${bucket.key}-${bucket.currency}`}>
                      {money(bucket.net, bucket.currency)}
                    </span>
                  ),
                  refunded: money(bucket.refunded, bucket.currency),
                  chargedBack: money(bucket.chargedBack, bucket.currency),
                },
              }))}
            />
          )}
        </div>
      </Panel>

      <Panel title={t('share.heading')} description={t('share.hint')}>
        {!share.ok ? (
          <ReadNotice reason={share.reason} />
        ) : (
          <div className="flex flex-col gap-4">
            <p className="text-sm" data-testid="brand-share-hold">
              {share.data.holdDays === null
                ? t('share.noHold')
                : t('share.hold', { days: share.data.holdDays })}
            </p>
            <p
              className="text-sm"
              data-testid="brand-share-account"
              data-ready={String(share.data.payoutAccountReady)}
            >
              {share.data.payoutAccountReady ? (
                t('share.accountReady')
              ) : (
                <>
                  {t('share.accountMissing')}{' '}
                  <Link
                    href={payoutAccountPath(businessId) as Route}
                    prefetch={false}
                    className={LINK}
                    data-testid="brand-share-account-link"
                  >
                    {t('share.accountLink')}
                  </Link>
                </>
              )}
            </p>
            <DataTable
              caption={t('share.balances')}
              empty={t('share.noBalance')}
              columns={[
                { key: 'currency', header: t('share.columns.currency') },
                { key: 'payable', header: t('share.columns.payable'), numeric: true },
                { key: 'holding', header: t('share.columns.holding'), numeric: true },
                { key: 'minimum', header: t('share.columns.minimum'), numeric: true },
              ]}
              rows={share.data.balances.map((balance) => ({
                key: balance.currency,
                cells: {
                  currency: balance.currency,
                  payable: (
                    <span data-testid={`brand-share-payable-${balance.currency}`}>
                      {money(balance.payableMinor, balance.currency)}
                    </span>
                  ),
                  holding: money(balance.holdingMinor, balance.currency),
                  minimum:
                    balance.minimumMinor === null
                      ? t('share.noMinimum')
                      : money(balance.minimumMinor, balance.currency),
                },
              }))}
            />
          </div>
        )}
      </Panel>

      <Panel title={t('payouts.heading')} description={t('payouts.hint')}>
        {!share.ok ? (
          <ReadNotice reason={share.reason} />
        ) : (
          <div className="flex flex-col gap-4">
            <DataTable
              caption={t('payouts.heading')}
              empty={t('payouts.empty')}
              columns={[
                { key: 'made', header: t('payouts.columns.made') },
                { key: 'amount', header: t('payouts.columns.amount'), numeric: true },
                { key: 'status', header: t('payouts.columns.status') },
                { key: 'entries', header: t('payouts.columns.entries') },
                { key: 'paid', header: t('payouts.columns.paid') },
              ]}
              rows={share.data.items.map((payout) => {
                const errorKey =
                  payout.status === 'failed' ? payoutErrorKey(payout.lastError) : undefined;
                return {
                  key: payout.id,
                  cells: {
                    made: day(payout.createdAt),
                    amount: money(payout.amountMinor, payout.currency),
                    status: (
                      <span className="flex flex-col items-start gap-1">
                        <Badge
                          size="sm"
                          tone={PAYOUT_TONES[payout.status]}
                          data-testid={`brand-payout-status-${payout.id}`}
                          data-status={payout.status}
                        >
                          {t(`payouts.statuses.${payout.status}`)}
                        </Badge>
                        {errorKey === undefined ? null : (
                          <span
                            className="text-xs text-foreground-muted"
                            data-testid={`brand-payout-error-${payout.id}`}
                          >
                            {t(errorKey, { error: payout.lastError ?? '' })}
                          </span>
                        )}
                      </span>
                    ),
                    entries: (
                      <ul
                        className="flex flex-col gap-0.5 text-xs"
                        data-testid={`brand-payout-lines-${payout.id}`}
                      >
                        {payout.lines.map((line) => (
                          <li key={`${line.transactionId}-${line.kind}`}>
                            {t(`payouts.kinds.${line.kind}`, {
                              amount: money(line.amountMinor, payout.currency),
                              basis: money(line.basisMinor, payout.currency),
                            })}
                          </li>
                        ))}
                      </ul>
                    ),
                    paid: payout.paidAt === null ? '—' : day(payout.paidAt),
                  },
                };
              })}
            />
            {after === undefined && share.data.nextAfter === null ? null : (
              <nav aria-label={t('payouts.pages')} className="flex flex-wrap gap-4 text-sm">
                {after === undefined ? null : (
                  <Link
                    href={`${reportsPath}?${windowQuery}` as Route}
                    prefetch={false}
                    className={LINK}
                  >
                    {t('firstPage')}
                  </Link>
                )}
                {share.data.nextAfter === null ? null : (
                  <Link
                    href={`${reportsPath}?${windowQuery}&after=${share.data.nextAfter}` as Route}
                    prefetch={false}
                    className={LINK}
                  >
                    {t('nextPage')}
                  </Link>
                )}
              </nav>
            )}
          </div>
        )}
      </Panel>
    </div>
  );
}
