/**
 * Home Feed ▸ Card Actions (`HOME-6`, feature map §40).
 *
 * How much the seven `HOME-2` card actions are being used, across the
 * catalogue, and which products carry the most. `GET /admin/feed/card-actions`
 * is new in this task: the counters live in `product_stats`, which
 * `modules/business` owns, and the feed reads them through `PRODUCT_FEED` — the
 * same port and the same reason as the featured list.
 *
 * ## Read-only, structurally
 *
 * The counters are a debounced roll-up of `product_actions` in Cassandra. A
 * console able to edit them would be a console able to invent engagement, and
 * the ranking formula reads the same numbers.
 *
 * ## What the gifts column counts
 *
 * Gifts *paid for* (P76): `modules/business` logs one when `gift.updated`
 * arrives with `change: 'sent'`, not when somebody opens the sheet. Money ▸ Gifts
 * is where the money is; this is the engagement count. `lastAggregatedAt: null`
 * still means the job has not run for that product, which is a different fact
 * from "nobody has liked it".
 *
 * ## Over time (P89 · TASK-089c)
 *
 * Below the counters, HOME-6's masonry dashboard from `analytics_facts`: the
 * same actions plus product views per UTC day, sliced by category, and the
 * products that led them. The counters above are `product_stats`' running
 * totals; the figures below are recomputed nightly per day, so the two answer
 * different questions and neither is derived from the other.
 */

import type { Metadata } from 'next';
import { Badge, Button, Select } from '@jeiger/ui';
import {
  CARD_ACTION_COLUMNS,
  type CardActionColumn,
  type CardActionProduct,
} from '@jeiger/contracts';

import { AnalyticsConsolePage } from '@/components/analytics/analytics-console-page';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { MASONRY_CONSOLE } from '@/lib/analytics-consoles';
import { cardActions } from '@/lib/server/feed';

export const metadata: Metadata = { title: 'Card Actions' };

/**
 * The counter labels, in `HOME-2`'s own order. Like and Wishlist are toggles, so
 * these two are taps, not the people who like or wish a product now (q1292).
 */
const LABELS: Readonly<Record<CardActionColumn, string>> = {
  likes: 'Like taps',
  wishlists: 'Wishlist taps',
  rates: 'Ratings',
  gifts: 'Gifts',
  createEvents: 'Events created',
  shares: 'Shares',
  visits: 'Visits',
};

export default async function CardActionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const asked = one(params['sortBy']);
  const sortBy = CARD_ACTION_COLUMNS.find((column) => column === asked);

  const report = await cardActions(sortBy);

  return (
    <>
      <PageHeader
        title="Card Actions"
        description="The seven actions a masonry card offers, counted across every product that has a stats row. The engagement term of the ranking formula reads the same numbers."
      />

      <Panel
        title="Totals"
        description={
          report.ok
            ? `Across ${report.data.totals.products} product${report.data.totals.products === 1 ? '' : 's'} with a stats row.`
            : undefined
        }
      >
        {report.ok ? (
          <>
            <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4 lg:grid-cols-7">
              {CARD_ACTION_COLUMNS.map((column) => (
                <div key={column}>
                  <dt className="text-xs text-foreground-muted">{LABELS[column]}</dt>
                  <dd className="font-mono text-lg tabular-nums">
                    {report.data.totals[column].toLocaleString('en')}
                  </dd>
                </div>
              ))}
            </dl>
            <p className="pt-3 text-xs text-foreground-muted">
              Gifts counts gifts that were paid for; what they were paid, refunded and redeemed is
              on Money ▸ Gifts.
            </p>
          </>
        ) : (
          <ReadNotice reason={report.reason} />
        )}
      </Panel>

      <Panel
        title="Most used cards"
        description="Every status, including archived: a like on a product that has since been archived still happened, and a total that quietly excluded it would reconcile with nothing."
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="sortBy"
              label="Order by"
              defaultValue={report.ok ? report.data.sortedBy : 'likes'}
              options={CARD_ACTION_COLUMNS.map((value) => ({ value, label: LABELS[value] }))}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      >
        {report.ok ? (
          <DataTable
            caption="Products ordered by the selected card action, with each product's own status and roll-up time."
            empty="No product has a stats row yet. The roll-up is debounced and runs after an action is recorded, so an empty table on a new deployment is the expected state."
            columns={[
              { key: 'name', header: 'Product' },
              { key: 'business', header: 'Business' },
              // One column per counter, derived from the contract's own list so
              // a counter added there appears here with no change.
              ...CARD_ACTION_COLUMNS.map((column) => ({
                key: column,
                header: LABELS[column],
                numeric: true,
              })),
              { key: 'aggregated', header: 'Rolled up', mono: true },
            ]}
            rows={report.data.items.map((row) => ({
              key: row.productId,
              cells: {
                name: (
                  <span className="flex flex-wrap items-baseline gap-2">
                    {row.name}
                    {row.featured ? (
                      <Badge mono size="sm" tone="uv">
                        featured
                      </Badge>
                    ) : null}
                    {row.status === 'active' ? null : (
                      <Badge mono size="sm" tone="neutral">
                        {row.status}
                      </Badge>
                    )}
                  </span>
                ),
                business: row.businessName,
                // The seven counters, keyed by the same column names.
                ...countsOf(row),
                aggregated:
                  row.lastAggregatedAt === null ? (
                    <span className="text-foreground-subtle">never</span>
                  ) : (
                    row.lastAggregatedAt.slice(0, 16).replace('T', ' ')
                  ),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={report.reason} />
        )}
      </Panel>

      {/*
        P89c · HOME-6 over time: the masonry dashboard has no §40 node of its
        own, so it is drawn on the page §40 gives card actions — added below
        the counters, never in place of them (P83d).
      */}
      <AnalyticsConsolePage
        entry={MASONRY_CONSOLE}
        path="/home-feed/card-actions-likes-wishlists-ratings-gifts"
        searchParams={params}
        headed={false}
      />
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}

/**
 * A row's seven counters, keyed by column.
 *
 * Built from `CARD_ACTION_COLUMNS` rather than spelled out, so a counter added
 * to the contract gets a column *and* a cell from the same list — which is what
 * stops a new column rendering permanently blank.
 */
function countsOf(row: CardActionProduct): Record<CardActionColumn, string> {
  return Object.fromEntries(
    CARD_ACTION_COLUMNS.map((column) => [column, row[column].toLocaleString('en')]),
  ) as Record<CardActionColumn, string>;
}
