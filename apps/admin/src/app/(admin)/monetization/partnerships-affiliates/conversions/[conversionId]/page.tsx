/**
 * One affiliate conversion (TASK-106l · `MON-4`; ADR-164): what was bought,
 * by whom (the fraud review is the one view that names the buyer), the click
 * that decided it, why it was refused, and its accrual and reversal entries
 * summing to the commission it earns now. Read-only.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { affiliateNetOf, IdSchema } from '@jeiger/contracts';

import { Facts } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { businessPath, instantText } from '@/lib/certified-partner-consoles';
import {
  CONVERSIONS_PATH,
  CONVERSION_STATE_LABELS,
  REFUSAL_REASON_TEXT,
  partnerPath,
} from '@/lib/partner-consoles';
import { getConversion } from '@/lib/server/partners';

export const metadata: Metadata = { title: 'Affiliate conversion' };

export default async function ConversionPage({
  params,
}: {
  readonly params: Promise<{ readonly conversionId: string }>;
}): Promise<React.JSX.Element> {
  const conversionId = decodeURIComponent((await params).conversionId);
  if (!IdSchema.safeParse(conversionId).success) {
    return (
      <>
        <PageHeader title="Affiliate conversion" />
        <EmptyNotice>That is not a conversion id.</EmptyNotice>
      </>
    );
  }
  const read = await getConversion(conversionId);
  if (!read.ok) {
    return (
      <>
        <PageHeader title="Affiliate conversion" />
        {read.reason === 'not_found' ? (
          <EmptyNotice>
            No conversion has that id.{' '}
            <Link
              className="text-link underline underline-offset-2"
              href={CONVERSIONS_PATH as Route}
            >
              Back to the conversions
            </Link>
          </EmptyNotice>
        ) : (
          <ReadNotice reason={read.reason} />
        )}
      </>
    );
  }
  const conversion = read.data;
  const state = CONVERSION_STATE_LABELS[conversion.state];
  const net = affiliateNetOf(conversion.entries);

  return (
    <>
      <PageHeader
        title="Affiliate conversion"
        description={`A ${conversion.source} purchase of ${formatMoney(conversion.amountMinor, conversion.currency)} on ${instantText(conversion.occurredAt)}.`}
      />
      <p className="text-sm">
        <Link className="text-link underline underline-offset-2" href={CONVERSIONS_PATH as Route}>
          Back to the conversions
        </Link>
      </p>

      <Panel title="Verdict">
        <div className="mb-3">
          <Badge size="sm" tone={state.tone}>
            {state.label}
          </Badge>
        </div>
        {conversion.refusalReason === null ? null : (
          <p className="mb-3 text-sm">{REFUSAL_REASON_TEXT[conversion.refusalReason]}</p>
        )}
        <Facts
          items={[
            ['Conversion id', conversion.id],
            [
              'Partner',
              <Link
                key="partner"
                className="text-link underline underline-offset-2"
                href={partnerPath(conversion.partnerId) as Route}
              >
                {conversion.partnerId}
              </Link>,
            ],
            ['Link id', conversion.linkId],
            ['Click id', conversion.clickId],
            ['Clicked', instantText(conversion.clickedAt)],
            ['Purchased', instantText(conversion.occurredAt)],
          ]}
        />
      </Panel>

      <Panel title="Purchase">
        <Facts
          items={[
            ['Source', `${conversion.source} ${conversion.sourceId}`],
            ['Link covered', conversion.targetKind === 'product' ? 'a product' : 'a listing'],
            ['Product id', conversion.productId ?? '—'],
            [
              'Business',
              <Link
                key="business"
                className="text-link underline underline-offset-2"
                href={businessPath(conversion.businessId) as Route}
              >
                {conversion.businessId}
              </Link>,
            ],
            ['Region', conversion.region ?? '—'],
            ['Amount', formatMoney(conversion.amountMinor, conversion.currency)],
            [
              'Buyer',
              conversion.buyerUserId === null ? (
                'Erased'
              ) : (
                <Link
                  key="buyer"
                  className="text-link underline underline-offset-2"
                  href={`/users/${encodeURIComponent(conversion.buyerUserId)}` as Route}
                >
                  {conversion.buyerUserId}
                </Link>
              ),
            ],
          ]}
        />
      </Panel>

      <Panel
        title="Commission"
        description="Append-only entries: an accrual when attributed, a reversal when the purchase is refunded, cancelled or charged back. The commission is their net."
      >
        {conversion.priced ? null : (
          <p className="mb-3 text-sm text-foreground-muted">
            No affiliate_commission row priced the partner when it converted, so it earns nothing —
            a row written later does not reach back.
          </p>
        )}
        <DataTable
          caption="Commission entries"
          columns={[
            { key: 'when', header: 'When', mono: true },
            { key: 'kind', header: 'Entry' },
            { key: 'amount', header: 'Amount', numeric: true },
          ]}
          rows={conversion.entries.map((entry, index) => ({
            key: `${entry.createdAt}:${index}`,
            cells: {
              when: instantText(entry.createdAt),
              kind: entry.kind === 'accrual' ? 'Accrual' : 'Reversal',
              amount: `${entry.kind === 'reversal' ? '−' : ''}${formatMoney(entry.amountMinor, entry.currency)}`,
            },
          }))}
          empty={
            conversion.state === 'refused'
              ? 'A refused conversion owes nothing.'
              : 'No entry: nothing was owed.'
          }
        />
        <p className="mt-3 text-sm">
          Net: <span className="font-mono">{formatMoney(net, conversion.currency)}</span>
          {net === conversion.commissionMinor ? null : (
            <span className="text-warning">
              {' '}
              — the API says {formatMoney(conversion.commissionMinor, conversion.currency)}; the
              entries and the figure disagree.
            </span>
          )}
        </p>
      </Panel>
    </>
  );
}
