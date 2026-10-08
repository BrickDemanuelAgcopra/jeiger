/**
 * One payout to a brand's operator (TASK-107e · `MON-4`; P107i's
 * `GET /admin/brand-payouts/:id` and `POST …/retry`, ADR-171): its amount,
 * status and why the last attempt failed, and every rev-share entry it
 * claimed (an accrual adds, a reversal subtracts). Retry is drawn for a
 * `failed` payout to a `permission.finance.manage` holder; the same ledger
 * row and transfer key are reused, so a press can never pay twice.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { IdSchema, brandPayoutRetryable } from '@jeiger/contracts';

import { RetryBrandPayoutButton } from '@/components/brands/forms';
import { CsrfField } from '@/components/csrf-field';
import { Facts, Key } from '@/components/dating/rule-panels';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import {
  BRAND_OUTCOMES,
  BRAND_PAYOUTS_PATH,
  BRAND_PAYOUT_STATUS_TEXT,
  BRAND_PAYOUT_STATUS_TONES,
  brandOutcomeOf,
  brandPath,
  payoutErrorText,
} from '@/lib/brand-consoles';
import { instantText } from '@/lib/certified-partner-consoles';
import { can } from '@/lib/operator';
import { partnerPath } from '@/lib/partner-consoles';
import { getBrandPayout } from '@/lib/server/brands';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Operator payout' };

const LINK = 'text-link underline underline-offset-2';

export default async function BrandPayoutPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ readonly payoutId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const payoutId = decodeURIComponent((await params).payoutId);
  const outcome = brandOutcomeOf((await searchParams)['done']);
  const back = (
    <p className="text-sm">
      <Link className={LINK} href={BRAND_PAYOUTS_PATH as Route}>
        Back to the operator payouts
      </Link>
    </p>
  );
  if (!IdSchema.safeParse(payoutId).success) {
    return (
      <>
        <PageHeader title="Operator payout" />
        <EmptyNotice>That is not a payout id.</EmptyNotice>
        {back}
      </>
    );
  }

  const [session, payout] = await Promise.all([currentSession(), getBrandPayout(payoutId)]);
  if (!payout.ok) {
    return (
      <>
        <PageHeader title="Operator payout" />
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
        description={BRAND_PAYOUT_STATUS_TEXT[current.status]}
      />
      {back}
      {outcome === undefined ? null : (
        <output className="block rounded-md border border-border bg-surface-muted px-3 py-2 text-sm">
          {BRAND_OUTCOMES[outcome]}
        </output>
      )}

      <Panel title="Payout">
        <div className="mb-3">
          <Badge
            size="sm"
            mono
            tone={BRAND_PAYOUT_STATUS_TONES[current.status]}
            data-testid="payout-status"
          >
            {current.status}
          </Badge>
        </div>
        <Facts
          items={[
            ['Payout id', current.id],
            [
              'Brand',
              <Link
                key="brand"
                className={`font-mono ${LINK}`}
                href={brandPath(current.brandId) as Route}
              >
                {current.brandId}
              </Link>,
            ],
            [
              'Operator partner',
              <Link
                key="partner"
                className={`font-mono ${LINK}`}
                href={partnerPath(current.partnerId) as Route}
              >
                {current.partnerId}
              </Link>,
            ],
            ['Amount', formatMoney(current.amountMinor, current.currency)],
            ['Attempts', String(current.attempts)],
            ['Last error', payoutErrorText(current.lastError)],
            ['Made', instantText(current.createdAt)],
            ['Paid', instantText(current.paidAt)],
          ]}
        />
      </Panel>

      {brandPayoutRetryable(current.status) ? (
        <Panel title="Retry">
          {canManage ? (
            <RetryBrandPayoutButton payoutId={current.id} csrfField={<CsrfField />} />
          ) : (
            <output className="block text-sm text-foreground-muted">
              Retrying a payout needs <Key>permission.finance.manage</Key>, which you do not hold.
            </output>
          )}
        </Panel>
      ) : null}

      <Panel
        title="Entries claimed"
        description="An accrual is the operator's share of JEIGER's fee on one charge; a reversal takes back the share of what a refund or chargeback returned. Each entry is claimed by one payout only."
      >
        <DataTable
          caption="Rev-share entries this payout claimed"
          columns={[
            { key: 'when', header: 'Entered', mono: true },
            { key: 'kind', header: 'Kind', mono: true },
            { key: 'basis', header: 'On', numeric: true },
            { key: 'amount', header: 'Amount', numeric: true },
            { key: 'transaction', header: 'Transaction', mono: true },
          ]}
          rows={current.lines.map((line) => ({
            key: `${line.transactionId}-${line.kind}`,
            cells: {
              when: instantText(line.createdAt),
              kind: line.kind,
              basis: formatMoney(line.basisMinor, current.currency),
              amount: `${line.kind === 'reversal' ? '−' : ''}${formatMoney(line.amountMinor, current.currency)}`,
              transaction: line.transactionId,
            },
          }))}
          empty="This payout claimed no entry."
        />
      </Panel>
    </>
  );
}
