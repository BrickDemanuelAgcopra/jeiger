/**
 * One affiliate payout (TASK-106u · `MON-4`; P106i's
 * `GET /admin/affiliate-payouts/:id` and `POST …/retry`, ADR-167): its
 * amount, status and why the last attempt failed, and every commission entry
 * it claimed (an accrual adds, a reversal subtracts). Retry is drawn for a
 * `failed` payout to a `permission.finance.manage` holder; the same ledger row
 * and transfer key are reused, so a press can never pay twice.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema, affiliatePayoutRetryable } from '@jeiger/contracts';

import { CsrfField } from '@/components/csrf-field';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { RetryPayoutButton } from '@/components/partners/forms';
import { DataTable } from '@/components/table';
import { instantText } from '@/lib/certified-partner-consoles';
import { can } from '@/lib/operator';
import {
  PARTNER_OUTCOMES,
  PAYOUTS_PATH,
  PAYOUT_STATUS_TEXT,
  PAYOUT_STATUS_TONES,
  conversionPath,
  partnerOutcomeOf,
  partnerPath,
} from '@/lib/partner-consoles';
import { getPayout } from '@/lib/server/partners';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Affiliate payout' };

export default async function PayoutPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly payoutId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const payoutId = decodeURIComponent((await params).payoutId);
  const outcome = partnerOutcomeOf((await searchParams)['done']);
  const back = (
    <p className="text-sm">
      <Link className="text-link underline underline-offset-2" href={PAYOUTS_PATH as Route}>
        Back to the payouts
      </Link>
    </p>
  );
  if (!IdSchema.safeParse(payoutId).success) {
    return (
      <>
        <PageHeader title="Affiliate payout" />
        <EmptyNotice>That is not a payout id.</EmptyNotice>
        {back}
      </>
    );
  }

  const [session, payout] = await Promise.all([currentSession(), getPayout(payoutId)]);
  if (!payout.ok) {
    return (
      <>
        <PageHeader title="Affiliate payout" />
        {payout.reason === 'not_found' ? (
          <EmptyNotice>No payout has that id.</EmptyNotice>
        ) : (
          <ReadNotice reason={payout.reason} />
        )}
        {back}
      </>
    );
  }
  const current = payout.data;
  const canManage = can(session, 'permission.finance.manage');

  return (
    <>
      <PageHeader
        title={`Payout of ${formatMoney(current.amountMinor, current.currency)}`}
        description={PAYOUT_STATUS_TEXT[current.status]}
      />
      {back}
      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {PARTNER_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Payout">
        <div className="mb-3">
          <Badge
            size="sm"
            mono
            tone={PAYOUT_STATUS_TONES[current.status]}
            data-testid="payout-status"
          >
            {current.status}
          </Badge>
        </div>
        <Facts
          items={[
            ['Payout id', current.id],
            [
              'Partner',
              <Link
                key="partner"
                className="font-mono text-link underline underline-offset-2"
                href={partnerPath(current.partnerId) as Route}
              >
                {current.partnerId}
              </Link>,
            ],
            ['Amount', formatMoney(current.amountMinor, current.currency)],
            ['Attempts', String(current.attempts)],
            ['Last error', current.lastError ?? '—'],
            ['Made', instantText(current.createdAt)],
            ['Paid', instantText(current.paidAt)],
          ]}
        />
      </Panel>

      {affiliatePayoutRetryable(current.status) ? (
        <Panel title="Retry">
          {canManage ? (
            <RetryPayoutButton payoutId={current.id} csrfField={<CsrfField />} />
          ) : (
            <output className="block text-sm text-foreground-muted">
              Retrying a payout needs <Key>permission.finance.manage</Key>, which you do not hold.
            </output>
          )}
        </Panel>
      ) : null}

      <Panel
        title="Entries claimed"
        description="An accrual adds to the payout, a reversal subtracts. Each entry is claimed by one payout only."
      >
        <DataTable
          caption="Commission entries this payout claimed"
          columns={[
            { key: 'when', header: 'Entered', mono: true },
            { key: 'kind', header: 'Kind', mono: true },
            { key: 'amount', header: 'Amount', numeric: true },
            { key: 'conversion', header: 'Conversion' },
          ]}
          rows={current.lines.map((line) => ({
            key: `${line.conversionId}-${line.kind}`,
            cells: {
              when: instantText(line.createdAt),
              kind: line.kind,
              amount: `${line.kind === 'reversal' ? '−' : ''}${formatMoney(line.amountMinor, current.currency)}`,
              conversion: (
                <Link
                  className="text-link underline underline-offset-2"
                  href={conversionPath(line.conversionId) as Route}
                >
                  {line.conversionId.slice(0, 8)}
                </Link>
              ),
            },
          }))}
          empty="This payout claimed no entry."
        />
      </Panel>
    </>
  );
}
