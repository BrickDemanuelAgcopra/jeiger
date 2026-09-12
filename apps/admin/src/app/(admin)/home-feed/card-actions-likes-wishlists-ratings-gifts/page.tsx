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
 * ## Three things on this screen are zero on purpose
 *
 * `gifts` until P76 — `POST /products/:id/actions` refuses `gift` by name
 * rather than logging it, because a counter for a gift nobody can pay for is a
 * number that means nothing. `createEvents` until P43's Date Event draft. And
 * `lastAggregatedAt: null` means the job has not run for that product, which is
 * a different fact from "nobody has liked it".
 */

import type { Metadata } from 'next';
import { Badge, Button, Select } from '@jeiger/ui';
import {
  CARD_ACTION_COLUMNS,
  type CardActionColumn,
  type CardActionProduct,
} from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { cardActions } from '@/lib/server/feed';

export const metadata: Metadata = { title: 'Card Actions' };

/** The counter labels, in `HOME-2`'s own order. */
const LABELS: Readonly<Record<CardActionColumn, string>> = {
  likes: 'Likes',
  wishlists: 'Wishlists',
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
            {report.data.totals.gifts === 0 ? (
              <p className="pt-3 text-xs text-foreground-muted">
                Gifts is structurally zero until <span className="font-mono">HOME-5</span> ships:
                the action endpoint refuses <span className="font-mono">gift</span> by name rather
                than logging it, because a counter for a gift nobody can pay for is a number that
                means nothing. The field is carried so this can say so.
              </p>
            ) : null}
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
