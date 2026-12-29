/**
 * Analytics ▸ Referrals and reported orders (TASK-339 · `MON-6`; feature map
 * §39 commissions row "referrals shown to the business").
 *
 * The Analytics page counts; this page lists. Three reads, each asking
 * `permission.business.analytics` at this listing — the key the page it hangs
 * off asks, which is why it is a sub-page of Analytics and not a nav node:
 *
 * - `GET /businesses/:id/ordering/orders` — the orders a delivery, takeout or
 *   catering provider reported from an Order tap, with where each claim stands;
 * - `GET /businesses/:id/ordering/referrals` — the Order taps themselves;
 * - `GET /businesses/:id/click-outs` — booking links followed to another site.
 *
 * **Nobody is named, because nothing stores who.** A tap and a click record
 * the surface and the instant; the page says so rather than leaving a reader
 * to wonder where the customer column is.
 *
 * A screen with no verb on it: nothing here is decided by the business. A
 * provider's statement decides a claim, and the commission is not shown — it
 * is what the provider owes JEIGER, not the listing.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getLocale, getTranslations } from 'next-intl/server';
import { Badge, formatMoney } from '@jeiger/ui';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { DataTable } from '@/components/table';
import { formatInstant } from '@/lib/developer-view';
import { can } from '@/lib/membership';
import { REPORTED_ORDER_TONES, shownOf } from '@/lib/referral-lists';
import { businessPath } from '@/lib/routes';
import { clickOutList, orderingReferrals, reportedOrders } from '@/lib/server/analytics';
import { membership } from '@/lib/server/memberships';

const ANALYTICS = 'permission.business.analytics';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('analytics.referrals');
  return { title: t('title') };
}

export default async function BusinessReferralsPage({
  params,
}: {
  readonly params: Promise<{ businessId: string }>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, t, locale] = await Promise.all([
    params,
    getTranslations('analytics.referrals'),
    getLocale(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, ANALYTICS)) return <PermissionRequired permission={ANALYTICS} />;

  const [orders, referrals, clickOuts] = await Promise.all([
    reportedOrders(businessId),
    orderingReferrals(businessId),
    clickOutList(businessId),
  ]);
  const shown = (count: number, total: number): string =>
    shownOf(count, total) === 'all' ? t('all', { total }) : t('newest', { count, total });

  return (
    <>
      <PageHeader title={t('title')} description={t('subtitle')} />
      <p className="text-sm">
        <Link
          className="text-link underline underline-offset-2"
          href={businessPath(businessId, 'analytics') as Route}
        >
          {t('back')}
        </Link>
      </p>

      <Panel title={t('orders.title')} description={t('orders.hint')}>
        {orders.ok ? (
          <div data-testid="reported-orders">
            <DataTable
              caption={t('orders.title')}
              columns={[
                { key: 'completed', header: t('orders.completed') },
                { key: 'provider', header: t('provider') },
                { key: 'order', header: t('orders.providerOrder'), mono: true },
                { key: 'surface', header: t('surface') },
                { key: 'subtotal', header: t('orders.subtotal'), numeric: true },
                { key: 'standing', header: t('orders.standing') },
              ]}
              rows={orders.data.items.map((order) => ({
                key: order.id,
                cells: {
                  completed: formatInstant(order.completedAt, locale),
                  provider: `${order.provider} · ${t(`mode.${order.mode}`)}`,
                  order: order.providerOrderId,
                  surface: t(`surfaces.${order.surface}`),
                  subtotal: formatMoney(order.subtotalMinor, order.currency, locale),
                  standing: (
                    <Badge size="sm" tone={REPORTED_ORDER_TONES[order.standing]}>
                      {t(`standing.${order.standing}`)}
                    </Badge>
                  ),
                },
              }))}
              empty={t('orders.none')}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              {shown(orders.data.items.length, orders.data.total)}
            </p>
          </div>
        ) : (
          <ReadNotice reason={orders.reason} />
        )}
      </Panel>

      <Panel title={t('taps.title')} description={t('taps.hint')}>
        {referrals.ok ? (
          <div data-testid="ordering-referrals">
            <DataTable
              caption={t('taps.title')}
              columns={[
                { key: 'at', header: t('when') },
                { key: 'provider', header: t('provider') },
                { key: 'surface', header: t('surface') },
                { key: 'reported', header: t('taps.reported') },
              ]}
              rows={referrals.data.items.map((referral) => ({
                key: referral.id,
                cells: {
                  at: formatInstant(referral.createdAt, locale),
                  provider: `${referral.provider} · ${t(`mode.${referral.mode}`)}`,
                  surface: t(`surfaces.${referral.surface}`),
                  reported: referral.reported ? t('taps.yes') : t('taps.no'),
                },
              }))}
              empty={t('taps.none')}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              {shown(referrals.data.items.length, referrals.data.total)}
            </p>
          </div>
        ) : (
          <ReadNotice reason={referrals.reason} />
        )}
      </Panel>

      <Panel title={t('clicks.title')} description={t('clicks.hint')}>
        {clickOuts.ok ? (
          <div data-testid="click-out-list">
            <DataTable
              caption={t('clicks.title')}
              columns={[
                { key: 'at', header: t('when') },
                { key: 'kind', header: t('clicks.link') },
                { key: 'surface', header: t('surface') },
              ]}
              rows={clickOuts.data.items.map((click) => ({
                key: click.id,
                cells: {
                  at: formatInstant(click.createdAt, locale),
                  kind: t(`clicks.kind.${click.kind}`),
                  surface: t(`clickSurfaces.${click.surface}`),
                },
              }))}
              empty={t('clicks.none')}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              {shown(clickOuts.data.items.length, clickOuts.data.total)}
            </p>
          </div>
        ) : (
          <ReadNotice reason={clickOuts.reason} />
        )}
      </Panel>
    </>
  );
}
