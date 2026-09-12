/**
 * Home Feed ▸ Featured Products (`HOME-7`, feature map §40).
 *
 * ## Read-only, and the absence of a button is the point
 *
 * Featuring a product is `PUT /businesses/:id/products/:id/featured`, which
 * checks the owning business's `masonry.featured.buy` limit. An administrator
 * flipping the column from this console would be paid placement with nothing
 * paid — the same argument `ProductWriteSchema` records for leaving `featured`
 * out of a product write. So this screen lists what is placed and says where a
 * placement comes from.
 *
 * ## Every status is listed, and a non-active one is the interesting row
 *
 * `products_featured_check` — `CHECK (NOT featured OR status = 'active')` —
 * should make an archived featured product impossible. A row here in any other
 * status is therefore a constraint that has been escaped, and filtering it out
 * would hide the one row worth seeing.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input } from '@jeiger/ui';
import { formatMoney } from '@jeiger/ui';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { featuredProducts } from '@/lib/server/feed';

export const metadata: Metadata = { title: 'Featured Products' };

export default async function FeaturedProductsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const businessId = one(params['businessId']);

  const featured = await featuredProducts(businessId);

  return (
    <>
      <PageHeader
        title="Featured Products"
        description="Every product currently holding paid masonry placement. A read — featuring one is a plan limit checked when it is bought, not a switch here."
      />

      <Panel title="Filter">
        <form className="flex items-end gap-3">
          <Input
            name="businessId"
            label="Business id"
            mono
            defaultValue={businessId ?? ''}
            hint="Empty lists every business."
            containerClassName="w-96"
          />
          <Button type="submit" variant="secondary">
            Show
          </Button>
        </form>
      </Panel>

      <Panel
        title="Placements"
        description={
          featured.ok
            ? pageSummary(featured.data.items.length, featured.data.total, 'featured products')
            : undefined
        }
      >
        {featured.ok ? (
          <DataTable
            caption="Products holding paid masonry placement, newest first, with the business that owns each."
            empty="Nothing holds paid placement. The masonry is ranking on the other four terms alone, which is the correct state for a platform with no advertisers yet."
            columns={[
              { key: 'name', header: 'Product' },
              { key: 'business', header: 'Business' },
              { key: 'price', header: 'Price', numeric: true },
              { key: 'status', header: 'Status' },
              { key: 'created', header: 'Created', mono: true },
              { key: 'id', header: 'Product id', mono: true },
            ]}
            rows={featured.data.items.map((row) => ({
              key: row.productId,
              cells: {
                name: row.name,
                business: row.businessName,
                price: row.priceMinor === null ? '—' : formatMoney(row.priceMinor, row.currency),
                status:
                  row.status === 'active' ? (
                    <Badge mono size="sm" tone="success">
                      active
                    </Badge>
                  ) : (
                    /*
                     * A featured product that is not live is placement paid for
                     * a card nobody sees, and the database constraint says it
                     * cannot happen — so it is flagged rather than listed
                     * quietly.
                     */
                    <Badge mono size="sm" tone="danger">
                      {row.status} — constraint escaped
                    </Badge>
                  ),
                created: row.createdAt.slice(0, 10),
                id: row.productId,
              },
            }))}
          />
        ) : (
          <ReadNotice reason={featured.reason} />
        )}
      </Panel>

      <Panel title="How a product gets here">
        <p className="text-sm text-foreground-muted">
          The owning business features it from its own dashboard, and{' '}
          <span className="font-mono">masonry.featured.buy</span> — a <em>limit</em>, not a boolean
          — caps how many it may hold at once. The ladder is set per plan on{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/subscriptions/entitlements' as Route}
          >
            Subscriptions ▸ Entitlements
          </Link>
          , and how often a featured card is interleaved is{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/home-feed/masonry-rules' as Route}
          >
            the featured ratio
          </Link>
          .
        </p>
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  const first = Array.isArray(value) ? value[0] : value;
  return first === undefined || first.length === 0 ? undefined : first;
}
