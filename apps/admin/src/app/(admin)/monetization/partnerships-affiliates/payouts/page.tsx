/**
 * Partnerships/Affiliates ▸ Payouts (TASK-106u · `MON-4`; P106i's
 * `GET /admin/affiliate-payouts`, ADR-167; PRD §12 q1155–q1157): what each
 * partner was paid, by partner and status, newest first, keyset First/Next.
 * A failed payout is retried on its own page.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import { AFFILIATE_PAYOUT_STATUSES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable } from '@/components/table';
import { instantText } from '@/lib/certified-partner-consoles';
import {
  AFFILIATES_PATH,
  PAYOUTS_PATH,
  PAYOUT_STATUS_TEXT,
  PAYOUT_STATUS_TONES,
  droppedPartnerId,
  partnerPath,
  payoutFilterOf,
  payoutPath,
} from '@/lib/partner-consoles';
import { listPayouts } from '@/lib/server/partners';

export const metadata: Metadata = { title: 'Affiliate payouts' };

export default async function PayoutsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const filter = payoutFilterOf(params);
  const unreadable = droppedPartnerId(params);
  const page = await listPayouts(filter);

  return (
    <>
      <PageHeader
        title="Affiliate payouts"
        description="Commission is paid per partner and currency over Stripe Connect once each entry has been held affiliates.payout_hold_days and the total reaches the currency's minimum in affiliates.payout_minimums. Until both are written, nothing is paid. A reversal counts against the next payout."
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={AFFILIATES_PATH as Route}>
          Back to Partnerships/Affiliates
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={PAYOUTS_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter payouts"
        >
          <div className="grid gap-1.5">
            <label htmlFor="filter-partner" className="type-caption text-foreground-muted">
              Partner id
            </label>
            <input
              id="filter-partner"
              name="partnerId"
              defaultValue={filter.partnerId ?? ''}
              className="h-9 w-80 rounded-card border border-border bg-surface px-2 font-mono text-sm"
            />
          </div>
          <FilterSelect
            id="filter-status"
            name="status"
            label="Status"
            value={filter.status}
            any="every status"
            options={AFFILIATE_PAYOUT_STATUSES.map((status) => ({ value: status, label: status }))}
          />
          <Button type="submit" size="sm" variant="secondary">
            Show
          </Button>
        </form>
        {unreadable ? (
          <output className="mt-3 block text-sm text-warning">
            That partner id is not an id, so every partner is shown.
          </output>
        ) : null}
        <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          {AFFILIATE_PAYOUT_STATUSES.map((status) => (
            <div key={status} className="contents">
              <dt className="font-mono">{status}</dt>
              <dd className="text-foreground-muted">{PAYOUT_STATUS_TEXT[status]}</dd>
            </div>
          ))}
        </dl>
      </Panel>

      <Panel title="Payouts" description="Newest first. GET /admin/affiliate-payouts.">
        {page.ok ? (
          <>
            <DataTable
              caption="Payouts, newest first"
              columns={[
                { key: 'made', header: 'Made', mono: true },
                { key: 'partner', header: 'Partner', mono: true },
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
                  partner: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={partnerPath(payout.partnerId) as Route}
                    >
                      {payout.partnerId.slice(0, 8)}
                    </Link>
                  ),
                  amount: formatMoney(payout.amountMinor, payout.currency),
                  status: (
                    <Badge
                      size="sm"
                      mono
                      tone={PAYOUT_STATUS_TONES[payout.status]}
                      data-testid={`payout-status-${payout.id}`}
                    >
                      {payout.status}
                    </Badge>
                  ),
                  entries: payout.lines.length,
                  paid: instantText(payout.paidAt),
                  open: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={payoutPath(payout.id) as Route}
                    >
                      Open
                    </Link>
                  ),
                },
              }))}
              empty="No payout matches."
            />
            <KeysetPager
              path={PAYOUTS_PATH}
              filter={{ partnerId: filter.partnerId, status: filter.status }}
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
