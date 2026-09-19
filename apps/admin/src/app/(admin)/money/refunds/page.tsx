/**
 * Money ▸ Refunds (P77 · TASK-077b · `CS-8`, `PLAN-3`; feature map §28
 * "refunds", §40 Money; ADR-085).
 *
 * Every `refund` row in the ledger, newest first, and what it returned money
 * for. Read-only: a refund is issued where its decision lives — a settlement's
 * page, a gift's row, a transaction on the finance console — so this list is
 * the record, not a second door.
 */

import type { Metadata } from 'next';

import { LedgerTable } from '@/components/money/ledger-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { adminLedger } from '@/lib/server/settlements';

export const metadata: Metadata = { title: 'Refunds' };

export default async function RefundsPage(): Promise<React.JSX.Element> {
  const refunds = await adminLedger('refund');
  return (
    <>
      <PageHeader
        title="Refunds"
        description="Every refund the ledger holds: cost-share shares returned on a cancellation, gifts, and subscription refunds."
      />
      {refunds.ok ? (
        <Panel title="Refunds" description={`${refunds.data.total} in all; the newest 100 shown.`}>
          <LedgerTable
            rows={refunds.data.items}
            caption="Refunds, newest first: when, what for, the state Stripe reported, the amount and Stripe's refund id."
            empty="No refunds yet."
            showFee={false}
          />
        </Panel>
      ) : (
        <ReadNotice reason={refunds.reason} />
      )}
    </>
  );
}
