/**
 * Money ▸ Revenue (`MON-2`, `PAY-1`; feature map §28 rows "MRR/ARR" and
 * "Store billing"; P95 · TASK-095; answers PRD §12 q496).
 *
 * Three reads. Revenue in a window, sliced by one dimension (`GET
 * /admin/finance/revenue`, the `revenueBy` Revenue Streams already uses);
 * recurring revenue per currency (`GET /admin/finance/mrr`, first called
 * here); and the store purchases whose price differed from the catalogue
 * (`GET /admin/finance/store-parity`) — q496 asked "which Money node shows the
 * list", and a price mismatch is a revenue question, so it is this one.
 *
 * The first two ask `permission.analytics.view`, the third `…finance.manage`;
 * each panel says so on its own when refused, rather than the page failing.
 * The analyses built on these — unit economics, cohorts, the forecast, the ad
 * revenue split — are Analytics ▸ Revenue's (q831), linked rather than redrawn.
 */

import type { Metadata } from 'next';
import { Button, Input, Select, formatMoney } from '@jeiger/ui';
import { REVENUE_DIMENSIONS } from '@jeiger/contracts';

import { EditorLink } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { one } from '@/components/pager';
import { DataTable, Dash } from '@/components/table';
import { financeWindowOf, revenueKeyLabel } from '@/lib/monetization-consoles';
import { recurringRevenue, storeParity } from '@/lib/server/money';
import { revenueBy } from '@/lib/server/monetization';

export const metadata: Metadata = { title: 'Revenue' };

export default async function MoneyRevenuePage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const dimension =
    REVENUE_DIMENSIONS.find((value) => value === one(params['dimension'])) ?? 'stream';
  const window = financeWindowOf(one(params['from']), one(params['to']), new Date());
  const [revenue, mrr, parity] = await Promise.all([
    revenueBy(dimension, window),
    recurringRevenue(),
    storeParity(),
  ]);

  return (
    <>
      <PageHeader
        title="Revenue"
        description="What was charged, kept, refunded and lost to chargebacks in a window; recurring revenue now; and store purchases charged at a price the catalogue did not say."
        actions={
          <form className="flex flex-wrap items-end gap-2">
            <Input name="from" label="From (UTC)" type="date" defaultValue={window.from} />
            <Input name="to" label="To (UTC)" type="date" defaultValue={window.to} />
            <Select
              name="dimension"
              label="By"
              defaultValue={dimension}
              options={REVENUE_DIMENSIONS.map((value) => ({ value, label: value }))}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      />
      {window.adjusted ? (
        <output className="block text-sm text-warning">
          That window could not be read, so the default is shown.
        </output>
      ) : null}

      <Panel
        title={`Revenue by ${dimension}`}
        description={`${window.from} to ${window.to}, both days included. Gross is what was charged; net is what JEIGER kept.`}
      >
        {revenue.ok ? (
          <DataTable
            caption={`Revenue by ${dimension} and currency`}
            empty="Nothing was charged in this window."
            columns={[
              { key: 'key', header: dimension },
              { key: 'currency', header: 'Currency', mono: true },
              { key: 'count', header: 'Charges', numeric: true },
              { key: 'gross', header: 'Gross', numeric: true },
              { key: 'net', header: 'Net', numeric: true },
              { key: 'refunded', header: 'Refunded', numeric: true },
              { key: 'chargedBack', header: 'Charged back', numeric: true },
              { key: 'tax', header: 'Tax', numeric: true },
            ]}
            rows={revenue.data.items.map((bucket) => ({
              key: `${bucket.key}:${bucket.currency}`,
              cells: {
                key: revenueKeyLabel(bucket.key),
                currency: bucket.currency,
                count: bucket.count,
                gross: formatMoney(bucket.gross, bucket.currency),
                net: formatMoney(bucket.net, bucket.currency),
                refunded: formatMoney(bucket.refunded, bucket.currency),
                chargedBack: formatMoney(bucket.chargedBack, bucket.currency),
                tax: formatMoney(bucket.tax, bucket.currency),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={revenue.reason} />
        )}
      </Panel>

      <Panel
        title="Recurring revenue"
        description="Now, per currency: every entitling subscription normalised to a month. A lifetime plan is not recurring and adds nothing."
      >
        {mrr.ok ? (
          <DataTable
            caption="Monthly and annual recurring revenue per currency"
            empty="No subscription is paying anything."
            columns={[
              { key: 'currency', header: 'Currency', mono: true },
              { key: 'subscriptions', header: 'Subscriptions', numeric: true },
              { key: 'mrr', header: 'MRR', numeric: true },
              { key: 'arr', header: 'ARR', numeric: true },
            ]}
            rows={mrr.data.items.map((row) => ({
              key: row.currency,
              cells: {
                currency: row.currency,
                subscriptions: row.subscriptions,
                mrr: formatMoney(row.mrr, row.currency),
                arr: formatMoney(row.arr, row.currency),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={mrr.reason} />
        )}
      </Panel>

      <Panel
        title="Store price mismatches"
        description="App Store and Play purchases charged at a price the plan catalogue did not say for that market (PRD §12 q496). The store's price stands — the purchase is recorded, never refused."
      >
        {parity.ok ? (
          <DataTable
            caption="Store purchases whose charged price differed from the catalogue, newest first"
            empty="Every store purchase matched the catalogue."
            columns={[
              { key: 'when', header: 'When (UTC)', mono: true },
              { key: 'store', header: 'Store', mono: true },
              { key: 'product', header: 'Product', mono: true },
              { key: 'region', header: 'Market', mono: true },
              { key: 'charged', header: 'Charged', numeric: true },
              { key: 'catalogue', header: 'Catalogue', numeric: true },
            ]}
            rows={parity.data.items.map((row) => ({
              key: row.transactionId,
              cells: {
                when: row.createdAt.slice(0, 16).replace('T', ' '),
                store: row.store,
                product: row.productId,
                region: row.region ?? <Dash />,
                charged: formatMoney(row.charged.amount, row.charged.currency),
                catalogue:
                  row.catalogue === null
                    ? 'not priced'
                    : formatMoney(row.catalogue.amount, row.catalogue.currency),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={parity.reason} />
        )}
      </Panel>

      <p className="text-sm text-foreground-muted">
        Unit economics, cohort lifetime value, the forecast and the ad revenue split are{' '}
        <EditorLink href="/analytics/revenue">Analytics ▸ Revenue</EditorLink>; what each stream
        charges is{' '}
        <EditorLink href="/monetization/revenue-streams">Monetization ▸ Revenue Streams</EditorLink>
        .
      </p>
    </>
  );
}
