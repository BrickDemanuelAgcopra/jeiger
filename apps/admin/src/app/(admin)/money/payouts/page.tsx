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
import { formatMoney } from '@jeiger/ui';

import { LedgerTable } from '@/components/money/ledger-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { payeeRecoveries } from '@/lib/server/money';
import { adminLedger } from '@/lib/server/settlements';

export const metadata: Metadata = { title: 'Payouts' };

export default async function PayoutsPage(): Promise<React.JSX.Element> {
  const [payouts, recoveries] = await Promise.all([adminLedger('payout'), payeeRecoveries()]);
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

      <Panel
        title="Owed back by payees"
        description="When a charge is lost to a dispute after its payee was paid, the transfer is reversed; what cannot be reversed is held back from that payee’s later payouts until nothing is owed. Covers gifts and vouchers."
      >
        {recoveries.ok ? (
          <>
            <p className="mb-3 text-sm" data-testid="recoveries-outstanding">
              {recoveries.data.outstanding.length === 0
                ? 'Nothing is outstanding.'
                : `Outstanding: ${recoveries.data.outstanding
                    .map((line) => formatMoney(line.amountMinor, line.currency))
                    .join(', ')}.`}
            </p>
            <DataTable
              caption="Recoveries, newest first: when it opened, why, what is owed, what has come back, and where it stands."
              empty="No payee has owed anything back."
              columns={[
                { key: 'opened', header: 'Opened' },
                { key: 'reason', header: 'Reason' },
                { key: 'owed', header: 'Owed', numeric: true },
                { key: 'recovered', header: 'Recovered', numeric: true },
                { key: 'status', header: 'Status' },
                { key: 'payee', header: 'Payee', mono: true },
              ]}
              rows={recoveries.data.items.map((recovery) => ({
                key: recovery.id,
                cells: {
                  opened: recovery.createdAt.slice(0, 10),
                  reason: recovery.reason,
                  owed: formatMoney(recovery.amountMinor, recovery.currency),
                  recovered: formatMoney(recovery.recoveredMinor, recovery.currency),
                  status: recovery.status,
                  payee: recovery.payeeId,
                },
              }))}
            />
          </>
        ) : (
          <ReadNotice reason={recoveries.reason} />
        )}
      </Panel>
    </>
  );
}
