/**
 * Businesses ▸ Products (`BIZ-6`, feature map §7, §40).
 *
 * The product catalogue across every business. `?status=pending` is the
 * moderation queue — what a new product waits in before it can appear on the
 * home page — and the unfiltered list is what an investigation starts from.
 *
 * ## Why a product is moderated at all
 *
 * A product is a picture, a price and a link, and the masonry puts it on the
 * front page of the platform. `ProductUrlPolicy` already refuses a Visit Site
 * target that is not allowed; a human decides everything else.
 *
 * ## `featured` is not a control here
 *
 * Paid placement is bought against the owning plan's `masonry.featured.buy`
 * limit. The column is shown because a featured product in the queue is worth
 * knowing about, and it is not editable for the same reason it is absent from
 * `ProductWriteSchema`.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, Input, Select, formatMoney } from '@jeiger/ui';
import { PRODUCT_STATUSES, type ProductStatus } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { ProductDecision } from '@/components/businesses/product-decision';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, pageSummary } from '@/components/table';
import { can } from '@/lib/operator';
import { PERMITS_PATH } from '@/lib/permit-consoles';
import { listProducts } from '@/lib/server/businesses';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Products' };

export default async function ProductsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = PRODUCT_STATUSES.find((value) => value === one(params['status'])) ?? 'pending';
  const q = one(params['q']);
  const businessId = one(params['businessId']);

  const [session, products] = await Promise.all([
    currentSession(),
    listProducts({
      status: status as ProductStatus,
      ...(q === undefined ? {} : { q }),
      ...(businessId === undefined ? {} : { businessId }),
    }),
  ]);

  const canVerify = session !== undefined && can(session, 'permission.business.verify');

  return (
    <>
      <PageHeader
        title="Products"
        description="Every product across every business. A product waits here before it can appear on the home page — the masonry is the front of the platform, and a picture with a price and a link is what it puts there."
      />

      <Panel title="Find">
        <form className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Input name="q" label="Name contains" defaultValue={q ?? ''} />
          <Input name="businessId" label="Business id" mono defaultValue={businessId ?? ''} />
          <Select
            name="status"
            label="Status"
            defaultValue={status}
            options={PRODUCT_STATUSES.map((value) => ({ value, label: value }))}
          />
          <Button type="submit" variant="secondary">
            Filter
          </Button>
        </form>
      </Panel>

      <Panel
        title="Catalogue"
        description={
          products.ok
            ? pageSummary(products.data.items.length, products.data.total, 'products')
            : undefined
        }
      >
        {products.ok ? (
          <DataTable
            caption="Products in the selected state, with their price, images, stock and moderation note."
            empty={
              status === 'pending'
                ? 'Nothing is waiting. A product reaches this queue when a business publishes it.'
                : `No ${status} products.`
            }
            columns={[
              { key: 'name', header: 'Product' },
              { key: 'business', header: 'Business' },
              { key: 'price', header: 'Price', numeric: true },
              { key: 'images', header: 'Images', numeric: true },
              { key: 'stock', header: 'Stock', mono: true },
              { key: 'url', header: 'Visit Site' },
              { key: 'status', header: 'Status' },
              { key: 'decide', header: '' },
            ]}
            rows={products.data.items.map((row) => ({
              key: row.id,
              cells: {
                name: (
                  <span className="flex flex-wrap items-baseline gap-2">
                    {row.name}
                    {row.featured ? (
                      <Badge mono size="sm" tone="uv">
                        featured
                      </Badge>
                    ) : null}
                  </span>
                ),
                business: (
                  <Link
                    className="text-link underline underline-offset-2 font-mono text-xs"
                    href={`/businesses/all-pending-claimed/${row.businessId}` as Route}
                  >
                    {row.businessId.slice(0, 8)}
                  </Link>
                ),
                price: row.priceMinor === null ? '—' : formatMoney(row.priceMinor, row.currency),
                images:
                  row.images.length === 0 ? (
                    /*
                     * A product with no image cannot enter the masonry at all —
                     * `HOME-1` is a grid of pictures — so approving one is
                     * approving something nobody will see. Worth flagging in
                     * the queue rather than discovering later.
                     */
                    <Badge mono size="sm" tone="warning">
                      none
                    </Badge>
                  ) : (
                    row.images.length
                  ),
                stock: row.stockStatus,
                url:
                  row.url === null ? (
                    <span className="text-xs text-foreground-subtle">the listing’s website</span>
                  ) : (
                    <span className="font-mono text-xs break-all">{row.url}</span>
                  ),
                status: (
                  <span className="space-y-1">
                    <Badge mono size="sm" tone={row.status === 'active' ? 'success' : 'neutral'}>
                      {row.status}
                    </Badge>
                    {row.moderationNote === null ? null : (
                      <span className="block text-xs text-foreground-muted">
                        {row.moderationNote}
                      </span>
                    )}
                  </span>
                ),
                decide:
                  canVerify && (row.status === 'pending' || row.status === 'rejected') ? (
                    <ProductDecision productId={row.id} csrfField={<CsrfField />} />
                  ) : null,
              },
            }))}
          />
        ) : (
          <ReadNotice reason={products.reason} />
        )}
      </Panel>

      {canVerify ? null : (
        <output className="block text-sm text-foreground-muted">
          You hold <span className="font-mono">permission.business.read</span> and not{' '}
          <span className="font-mono">permission.business.verify</span>, so the catalogue is listed
          and no decisions are offered.
        </output>
      )}

      <Panel title="Permits">
        <p className="text-sm text-foreground-muted">
          A product whose type requires a permit (FDA LTO and CPR for canned fish, NMIS for fresh
          meat, DTI PS/ICC for tires) cannot be published until each is approved and unexpired. The
          permits businesses file wait in{' '}
          <Link className="text-link underline underline-offset-2" href={PERMITS_PATH as Route}>
            Businesses ▸ Products ▸ Permits
          </Link>
          .
        </p>
      </Panel>

      <Panel title="Featuring one">
        <p className="text-sm text-foreground-muted">
          Not from here. A business features its own product against its plan&rsquo;s{' '}
          <span className="font-mono">masonry.featured.buy</span> limit — a ceiling on how many it
          may hold at once, not a switch — and an administrator flipping the column would be paid
          placement with nothing paid. What currently holds placement is{' '}
          <Link
            className="text-link underline underline-offset-2"
            href={'/home-feed/featured-products' as Route}
          >
            Home Feed ▸ Featured Products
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
