/**
 * Partnerships/Affiliates ▸ Conversions — the fraud review (TASK-106l ·
 * `MON-4`; ADR-164). Attributed, refused and reversed conversions, newest
 * first, by partner and state (`GET /admin/affiliate-conversions`), keyset
 * First/Next. Read-only: a conversion is decided by the attribution rule and a
 * refund reverses it; nothing here changes one.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, Button, formatMoney } from '@jeiger/ui';
import { AFFILIATE_CONVERSION_STATES } from '@jeiger/contracts';

import { KeysetPager } from '@/components/certified-partners/keyset-pager';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { FilterSelect } from '@/components/partners/filter-select';
import { DataTable } from '@/components/table';
import { instantText } from '@/lib/certified-partner-consoles';
import {
  AFFILIATES_PATH,
  CONVERSIONS_PATH,
  CONVERSION_STATE_LABELS,
  conversionFilterOf,
  conversionPath,
  droppedPartnerId,
  partnerPath,
} from '@/lib/partner-consoles';
import { listConversions } from '@/lib/server/partners';

export const metadata: Metadata = { title: 'Affiliate conversions' };

export default async function ConversionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const filter = conversionFilterOf(params);
  const unreadable = droppedPartnerId(params);
  const page = await listConversions(filter);

  return (
    <>
      <PageHeader
        title="Affiliate conversions"
        description="A purchase inside a link’s cookie window is attributed to the last valid click covering it — or refused, never handed to an earlier click. A refund reverses an attributed one by an entry of its own."
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={AFFILIATES_PATH as Route}>
          Back to Partnerships/Affiliates
        </Link>
      </p>

      <Panel title="Filter">
        <form
          method="get"
          action={CONVERSIONS_PATH}
          className="flex flex-wrap items-end gap-3"
          aria-label="Filter conversions"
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
            id="filter-state"
            name="state"
            label="State"
            value={filter.state}
            any="every state"
            options={AFFILIATE_CONVERSION_STATES.map((state) => ({
              value: state,
              label: CONVERSION_STATE_LABELS[state].label,
            }))}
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
      </Panel>

      <Panel title="Conversions" description="Newest first. GET /admin/affiliate-conversions.">
        {page.ok ? (
          <>
            <DataTable
              caption="Conversions, newest first"
              columns={[
                { key: 'when', header: 'Purchased', mono: true },
                { key: 'partner', header: 'Partner', mono: true },
                { key: 'state', header: 'State' },
                { key: 'amount', header: 'Purchase', numeric: true },
                { key: 'commission', header: 'Commission now', numeric: true },
                { key: 'open', header: 'Conversion' },
              ]}
              rows={page.data.items.map((conversion) => ({
                key: conversion.id,
                cells: {
                  when: instantText(conversion.occurredAt),
                  partner: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={partnerPath(conversion.partnerId) as Route}
                    >
                      {conversion.partnerId.slice(0, 8)}
                    </Link>
                  ),
                  state: (
                    <Badge size="sm" tone={CONVERSION_STATE_LABELS[conversion.state].tone}>
                      {CONVERSION_STATE_LABELS[conversion.state].label}
                      {conversion.refusalReason === null ? '' : ` — ${conversion.refusalReason}`}
                    </Badge>
                  ),
                  amount: formatMoney(conversion.amountMinor, conversion.currency),
                  commission: conversion.priced
                    ? formatMoney(conversion.commissionMinor, conversion.currency)
                    : 'unpriced',
                  open: (
                    <Link
                      className="text-link underline underline-offset-2"
                      href={conversionPath(conversion.id) as Route}
                    >
                      Open
                    </Link>
                  ),
                },
              }))}
              empty="No conversion matches."
            />
            <KeysetPager
              path={CONVERSIONS_PATH}
              filter={{ partnerId: filter.partnerId, state: filter.state }}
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
