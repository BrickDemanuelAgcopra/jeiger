/**
 * Money ▸ Payouts (P77 · TASK-077b · `CS-8`, `PAY-3`, `HOME-5`; feature map
 * §28 "payouts", §39 "venue bookings … commissions", §40 Money; ADR-084, ADR-085).
 *
 * Every Connect transfer JEIGER made to a business — a venue paid for a
 * cost-share event, a business paid for a redeemed gift — as its gross
 * `payout` row, the commission kept, and what was transferred (q470's shape).
 * A payout recorded but not transferred reads "not issued": the decision to
 * retry it is on the settlement's or the gift's own page.
 */

import type { Metadata } from 'next';

import { LedgerTable } from '@/components/money/ledger-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { adminLedger } from '@/lib/server/settlements';

export const metadata: Metadata = { title: 'Payouts' };

export default async function PayoutsPage(): Promise<React.JSX.Element> {
  const payouts = await adminLedger('payout');
  return (
    <>
      <PageHeader
        title="Payouts"
        description="Connect transfers to businesses: venues after a cost-share event, businesses after a gift is redeemed."
      />
      {payouts.ok ? (
        <Panel title="Payouts" description={`${payouts.data.total} in all; the newest 100 shown.`}>
          <LedgerTable
            rows={payouts.data.items}
            caption="Payouts, newest first: when, what for, the state, the gross amount, the commission kept, what was transferred, and Stripe's transfer id."
            empty="No payouts yet."
            showFee
          />
        </Panel>
      ) : (
        <ReadNotice reason={payouts.reason} />
      )}
    </>
  );
}
