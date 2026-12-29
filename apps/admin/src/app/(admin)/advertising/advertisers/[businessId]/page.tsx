/**
 * Advertising ▸ Advertisers ▸ one advertiser — its ad credits (`ADS-4`;
 * feature map §26; TASK-318's ledger, TASK-320).
 *
 * `GET /admin/ads/advertisers/:businessId/credits` (`permission.ad.read`): what
 * is left per currency and every entry; and `GET /admin/ads/invoices` for the
 * same business, so a credit is read beside the invoices it was spent on. A credit is advertising given back,
 * never cash: the daily invoice run takes it off the auction spend on the
 * advertiser's next invoice before any card is charged.
 *
 * The two writes ask `permission.ad.manage`, so a viewer without it reads the
 * ledger and is told which permission the forms need (P54). "Take back" is
 * drawn only for a grant nobody voided while its currency still holds a
 * balance (`voidableGrantIds`); how much comes back is the API's to decide.
 *
 * §40 gives this page no node: it is a child of Advertisers, reached from the
 * row it is about, as a campaign's page is reached from the queue.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { formatMoney } from '@jeiger/ui';
import { z } from 'zod';

import { GrantCreditForm, VoidCreditForm } from '@/components/advertising/credit-forms';
import { CsrfField } from '@/components/csrf-field';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { one, pageHref } from '@/components/pager';
import { DataTable, Dash } from '@/components/table';
import {
  AD_CREDIT_KIND_LABELS,
  AD_CREDIT_SOURCE_LABELS,
  adCreditOutcomeOf,
  voidableGrantIds,
} from '@/lib/ad-consoles';
import { can } from '@/lib/operator';
import { adCredits, adInvoicesOf } from '@/lib/server/advertising';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Advertiser' };

const MANAGE = 'permission.ad.manage';

export default async function AdvertiserPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const { businessId } = await params;
  if (!z.uuid().safeParse(businessId).success) notFound();
  const outcome = adCreditOutcomeOf(one((await searchParams)['done']));
  const [session, credits, invoices] = await Promise.all([
    currentSession(),
    adCredits(businessId),
    adInvoicesOf(businessId),
  ]);
  const canManage = can(session, MANAGE);
  const voidable = credits.ok ? voidableGrantIds(credits.data) : new Set<string>();
  const csrf = <CsrfField />;

  return (
    <>
      <PageHeader
        title="Advertiser"
        description="One business’s ad credits and invoices. A credit is advertising given back: it comes off the auction spend on the next invoice and is never paid out."
      />
      {outcome === undefined ? null : (
        <output className="block text-sm text-success" data-testid="credit-outcome">
          {outcome}
        </output>
      )}

      <Panel
        title="Balance"
        description={`Business ${businessId}`}
        actions={
          <Link
            href={pageHref('/advertising/campaigns', { status: 'all', businessId }, 0) as Route}
            className="text-sm text-link underline underline-offset-2"
          >
            Its campaigns
          </Link>
        }
      >
        {credits.ok ? (
          credits.data.balances.length === 0 ? (
            <p className="text-sm text-foreground-muted" data-testid="credit-none">
              This advertiser has never been given a credit.
            </p>
          ) : (
            <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4" data-testid="credit-balances">
              {credits.data.balances.map((balance) => (
                <div key={balance.currency} className="rounded-md border border-border px-3 py-2">
                  <dt className="text-xs text-foreground-muted">Left in {balance.currency}</dt>
                  <dd className="text-lg font-medium tabular-nums">
                    {formatMoney(balance.balanceMinor, balance.currency, 'en')}
                  </dd>
                </div>
              ))}
            </dl>
          )
        ) : (
          <ReadNotice reason={credits.reason} />
        )}
      </Panel>

      <Panel title="Grant a credit">
        {canManage ? (
          <GrantCreditForm
            csrfField={csrf}
            businessId={businessId}
            currency={credits.ok ? credits.data.entries[0]?.currency : undefined}
          />
        ) : (
          <p className="text-sm text-foreground-muted" data-testid="credit-needs-manage">
            Granting or taking back a credit needs {MANAGE}.
          </p>
        )}
      </Panel>

      <Panel
        title="Invoices"
        description="The newest fifty. What each was charged is already net of any credit spent on it."
      >
        {invoices.ok ? (
          <DataTable
            caption="This advertiser’s advertising invoices"
            empty="No invoice has been raised for this advertiser."
            columns={[
              { key: 'period', header: 'Period', mono: true },
              { key: 'amount', header: 'Charged', numeric: true },
              { key: 'status', header: 'Status' },
              { key: 'attempts', header: 'Attempts', numeric: true },
              { key: 'raised', header: 'Raised', mono: true },
            ]}
            rows={invoices.data.items.map((invoice) => ({
              key: invoice.id,
              cells: {
                period:
                  invoice.periodStart === invoice.periodEnd
                    ? invoice.periodStart
                    : `${invoice.periodStart} – ${invoice.periodEnd}`,
                amount: formatMoney(invoice.amountMinor, invoice.currency, 'en'),
                status: invoice.status,
                attempts: String(invoice.attempts),
                raised: invoice.createdAt.slice(0, 10),
              },
            }))}
          />
        ) : (
          <ReadNotice reason={invoices.reason} />
        )}
      </Panel>

      <Panel title="Ledger" description="Newest first. Nothing here is ever edited or removed.">
        {credits.ok ? (
          <DataTable
            caption="Every credit entry for this advertiser"
            empty="No entries."
            columns={[
              { key: 'day', header: 'Day', mono: true },
              { key: 'kind', header: 'Entry' },
              { key: 'amount', header: 'Amount', numeric: true },
              { key: 'why', header: 'For' },
              { key: 'reason', header: 'Reason' },
              { key: 'act', header: '' },
            ]}
            rows={credits.data.entries.map((entry) => ({
              key: entry.id,
              cells: {
                day: entry.createdAt.slice(0, 10),
                kind: AD_CREDIT_KIND_LABELS[entry.kind],
                amount: formatMoney(
                  entry.kind === 'grant' ? entry.amountMinor : -entry.amountMinor,
                  entry.currency,
                  'en',
                ),
                why: entry.source === null ? <Dash /> : AD_CREDIT_SOURCE_LABELS[entry.source],
                reason: entry.reason ?? <Dash />,
                act:
                  canManage && voidable.has(entry.id) ? (
                    <VoidCreditForm csrfField={csrf} businessId={businessId} creditId={entry.id} />
                  ) : null,
              },
            }))}
          />
        ) : (
          <ReadNotice reason={credits.reason} />
        )}
      </Panel>
    </>
  );
}
