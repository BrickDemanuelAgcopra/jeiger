/**
 * White-label Brands ▸ Payouts (TASK-107e · `MON-4`; P107i's
 * `GET /admin/brand-payouts`, ADR-171; PRD §12 q1182, q1186): what each
 * brand's operator was paid, by brand and status, newest first, keyset
 * First/Next. A failed payout is retried on its own page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import { BRAND_PAYOUT_STATUSES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable } from '@/components/table';
import {
  BRAND_PAYOUTS_PATH,
  BRAND_PAYOUT_STATUS_TEXT,
  BRAND_PAYOUT_STATUS_TONES,
  BRANDS_PATH,
  brandPath,
  brandPayoutFilterOf,
  brandPayoutPath,
  droppedBrandId,
} from '@/lib/brand-consoles';
import { instantText } from '@/lib/certified-partner-consoles';
import { brandNames, listBrandPayouts } from '@/lib/server/brands';

export const metadata: Metadata = { title: 'Operator payouts' };

const LINK = 'text-link underline underline-offset-2';

export default async function BrandPayoutsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const filter = brandPayoutFilterOf(params);
  const unreadable = droppedBrandId(params);
  const [page, names] = await Promise.all([listBrandPayouts(filter), brandNames()]);

  return (
    <>
      <PageHeader
        title="Operator payouts"
        description="A brand's operator is paid its share per currency over Stripe Connect once each share has been held brand.rev_share_hold_days and the total reaches the currency's minimum in brand.rev_share_minimums. Until the hold is written, nothing is paid. A reversal counts against the next payout."
      />
      <p className="text-sm">
        <Link className={LINK} href={BRANDS_PATH as Route}>
          Back to White-label Brands
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={BRAND_PAYOUTS_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter payouts"
        >
          <div className="grid gap-1.5">
            <label htmlFor="filter-brand" className="type-caption text-foreground-muted">
              Brand id
            </label>
            <input
              id="filter-brand"
              name="brandId"
              defaultValue={filter.brandId ?? ''}
              className="h-9 w-80 rounded-card border border-border bg-surface px-2 font-mono text-sm"
            />
          </div>
          <FilterSelect
            id="filter-status"
            name="status"
            label="Status"
            value={filter.status}
            any="every status"
            options={BRAND_PAYOUT_STATUSES.map((status) => ({ value: status, label: status }))}
          />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {unreadable ? (
          <output className="mt-3 block text-sm text-warning">
            That brand id is not an id, so every brand is shown.
          </output>
        ) : null}
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {BRAND_PAYOUT_STATUSES.map((status) => (
            <div key={status} className="contents">
              <dt className="font-mono">{status}</dt>
              <dd className="text-foreground-muted">{BRAND_PAYOUT_STATUS_TEXT[status]}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      <Panel title="Payouts" description="Newest first. GET /admin/brand-payouts.">
        {page.ok ? (
          <>
            <DataTable
              caption="Operator payouts, newest first"
              columns={[
                { key: 'made', header: 'Made', mono: true },
                { key: 'brand', header: 'Brand' },
                { key: 'amount', header: 'Amount', numeric: true },
                { key: 'status', header: 'Status' },
                { key: 'entries', header: 'Entries', numeric: true },
                { key: 'paid', header: 'Paid', mono: true },
                { key: 'open', header: 'Payout' },
              ]}
              rows={page.data.items.map((payout) => ({
                key: payout.id,
                cells: {
                  made: instantText(payout.createdAt),
                  brand: (
                    <Link className={LINK} href={brandPath(payout.brandId) as Route}>
                      {names.get(payout.brandId)?.name ?? payout.brandId.slice(0, 8)}
                    </Link>
                  ),
                  amount: formatMoney(payout.amountMinor, payout.currency),
                  status: (
                    <Badge
                      size="sm"
                      mono
                      tone={BRAND_PAYOUT_STATUS_TONES[payout.status]}
                      data-testid={`payout-status-${payout.id}`}
                    >
                      {payout.status}
                    </Badge>
                  ),
                  entries: payout.lines.length,
                  paid: instantText(payout.paidAt),
                  open: (
                    <Link className={LINK} href={brandPayoutPath(payout.id) as Route}>
                      Open
                    </Link>
                  ),
                },
              }))}
              empty="No payout matches."
            />
            <KeysetPager
              path={BRAND_PAYOUTS_PATH}
              filter={{ brandId: filter.brandId, status: filter.status }}
              after={filter.after}
              nextAfter={page.data.nextAfter}
            />
          </>
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>
    </>
  );
}
