/**
 * Partnerships/Affiliates ▸ Ordering referrals (TASK-339 · `MON-6`; feature map
 * §39 commissions row "referrals shown to the business and to Super Admin").
 *
 * Three lists of rows other screens only count, newest first, for every
 * listing or one (`?businessId=`, a GET form, so the choice is in the address):
 *
 * - **Order taps** — `GET /admin/ordering-referrals`, `permission.plan.read`;
 * - **reported orders** — `GET /admin/ordering-referrals/orders`, the same key:
 *   each claim with its commission and where it stands;
 * - **booking click-outs** — `GET /admin/click-outs`, `permission.analytics.view`.
 *
 * The keys differ, so each panel answers for itself and a refused one is a
 * notice, not a broken page. §40 gives this no node: it is a sub-page of
 * Partnerships/Affiliates, linked from Ordering statements, like that page.
 *
 * It decides nothing. A claim is moved by recording the provider's statement,
 * and no row names a person: none of the three tables stores one.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import type { ReportedOrderStanding } from '@jeiger/contracts';
import { z } from 'zod';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { instantText } from '@/lib/certified-partner-consoles';
import { ORDERING_REFERRALS_PATH, ORDERING_STATEMENTS_PATH } from '@/lib/partner-consoles';
import {
  PARTNER_PAGE_SIZE,
  listClickOuts,
  listOrderingReferrals,
  listReportedOrders,
} from '@/lib/server/partners';

export const metadata: Metadata = { title: 'Ordering referrals' };

const STANDING_TONE = {
  pending: 'neutral',
  approved: 'success',
  rejected: 'warning',
  reversed: 'danger',
} as const satisfies Record<ReportedOrderStanding, string>;

function shown(count: number, total: number): string {
  return count < total
    ? `The newest ${String(count)} of ${String(total)}.`
    : `${String(total)} in all.`;
}

export default async function OrderingReferralsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const typed = typeof params['businessId'] === 'string' ? params['businessId'].trim() : '';
  const businessId = z.uuid().safeParse(typed).success ? typed : undefined;
  const [referrals, orders, clickOuts] = await Promise.all([
    listOrderingReferrals(businessId),
    listReportedOrders(businessId),
    listClickOuts(businessId),
  ]);

  return (
    <>
      <PageHeader
        title="Ordering referrals"
        description="Every Order tap is a referral, an order a provider reports from one is a claim on its revenue share, and a followed booking link is a click-out. These are the rows themselves, newest first. None names a person: a tap and a click record a listing, a surface and an instant."
      />
      <p className="text-sm">
        <Link
          className="text-link underline underline-offset-2"
          href={ORDERING_STATEMENTS_PATH as Route}
        >
          Back to Ordering statements
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={ORDERING_REFERRALS_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter by listing"
        >
          <div className="grid gap-1.5">
            <label htmlFor="filter-business" className="type-caption text-foreground-muted">
              Show one listing (its id)
            </label>
            <input
              id="filter-business"
              name="businessId"
              defaultValue={businessId ?? ''}
              className="h-9 w-80 rounded-card border border-border bg-surface px-2 font-mono text-sm"
            />
          </div>
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {typed.length > 0 && businessId === undefined ? (
          <output className="mt-3 block text-sm text-warning">
            That is not a listing id, so every listing is shown.
          </output>
        ) : null}
      </Panel>

      <Panel
        title="Reported orders"
        description={`GET /admin/ordering-referrals/orders, at most ${String(PARTNER_PAGE_SIZE)}. Pending until a provider's statement decides the claim; reversed when the provider cancelled the order.`}
      >
        {orders.ok ? (
          <div data-testid="reported-orders">
            <DataTable
              caption="Orders providers reported, newest first"
              columns={[
                { key: 'completed', header: 'Completed', mono: true },
                { key: 'listing', header: 'Listing', mono: true },
                { key: 'provider', header: 'Provider', mono: true },
                { key: 'order', header: 'Provider order', mono: true },
                { key: 'surface', header: 'Surface', mono: true },
                { key: 'subtotal', header: 'Subtotal', numeric: true },
                { key: 'commission', header: 'Commission', numeric: true },
                { key: 'standing', header: 'Claim' },
              ]}
              rows={orders.data.items.map((order) => ({
                key: order.id,
                cells: {
                  completed: instantText(order.completedAt),
                  listing: order.businessId,
                  provider: `${order.provider} · ${order.mode}`,
                  order: order.providerOrderId,
                  surface: order.surface,
                  subtotal: formatMoney(order.subtotalMinor, order.currency),
                  commission: formatMoney(order.commissionMinor, order.currency),
                  standing: (
                    <Badge size="sm" mono tone={STANDING_TONE[order.standing]}>
                      {order.standing}
                    </Badge>
                  ),
                },
              }))}
              empty="No provider has reported an order."
            />
            <p className="pt-3 text-sm text-foreground-muted">
              {shown(orders.data.items.length, orders.data.total)}
            </p>
          </div>
        ) : (
          <ReadNotice reason={orders.reason} />
        )}
      </Panel>

      <Panel
        title="Order taps"
        description={`GET /admin/ordering-referrals, at most ${String(PARTNER_PAGE_SIZE)}. A tap earns nothing by itself; "reported" says a provider reported an order from it.`}
      >
        {referrals.ok ? (
          <div data-testid="ordering-referrals">
            <DataTable
              caption="Order taps, newest first"
              columns={[
                { key: 'at', header: 'Tapped', mono: true },
                { key: 'listing', header: 'Listing', mono: true },
                { key: 'provider', header: 'Provider', mono: true },
                { key: 'surface', header: 'Surface', mono: true },
                { key: 'reported', header: 'Order reported' },
              ]}
              rows={referrals.data.items.map((referral) => ({
                key: referral.id,
                cells: {
                  at: instantText(referral.createdAt),
                  listing: referral.businessId,
                  provider: `${referral.provider} · ${referral.mode}`,
                  surface: referral.surface,
                  reported: referral.reported ? 'Yes' : 'No',
                },
              }))}
              empty="Nobody has tapped Order."
            />
            <p className="pt-3 text-sm text-foreground-muted">
              {shown(referrals.data.items.length, referrals.data.total)}
            </p>
          </div>
        ) : (
          <ReadNotice reason={referrals.reason} />
        )}
      </Panel>

      <Panel
        title="Booking link click-outs"
        description={`GET /admin/click-outs, at most ${String(PARTNER_PAGE_SIZE)}. Taps on a listing's own booking link: they earn nothing.`}
      >
        {clickOuts.ok ? (
          <div data-testid="click-out-list">
            <DataTable
              caption="Booking link click-outs, newest first"
              columns={[
                { key: 'at', header: 'Followed', mono: true },
                { key: 'listing', header: 'Listing', mono: true },
                { key: 'kind', header: 'Link', mono: true },
                { key: 'surface', header: 'Surface', mono: true },
              ]}
              rows={clickOuts.data.items.map((click) => ({
                key: click.id,
                cells: {
                  at: instantText(click.createdAt),
                  listing: click.businessId,
                  kind: click.kind,
                  surface: click.surface,
                },
              }))}
              empty="No booking link was followed."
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
