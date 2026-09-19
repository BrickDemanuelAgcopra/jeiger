/**
 * Money ▸ Disputes (P77 · TASK-077b · `CS-8`, `PAY-3`; feature map §28
 * "chargebacks", §40 Money; ADR-009 q2, ADR-085 §6).
 *
 * Every card dispute Stripe reported, newest first, with the charge it was
 * raised against and what that charge paid for. A dispute on a cost-share
 * share holds its settlement and files a Trust & Safety case on the event; one
 * on a gift holds the gift. Nothing is decided here: the card network decides,
 * and the evidence deadline is Stripe's.
 */

import type { Metadata } from 'next';
import { Badge, formatMoney } from '@jeiger/ui';
import { CLOSED_DISPUTE_STATUSES, type AdminDispute } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable } from '@/components/table';
import { adminDisputes } from '@/lib/server/settlements';

export const metadata: Metadata = { title: 'Disputes' };

function against(dispute: AdminDispute): string {
  switch (dispute.transactionType) {
    case 'settlement':
      return 'Cost-share share (settlement held)';
    case 'gift':
      return 'Gift (held)';
    case null:
      return 'No ledger row — orphan';
    default:
      return dispute.transactionType;
  }
}

export default async function DisputesPage(): Promise<React.JSX.Element> {
  const disputes = await adminDisputes();
  return (
    <>
      <PageHeader
        title="Disputes"
        description="Card disputes and what they were raised against. A disputed cost-share share holds its settlement until the card network decides."
      />
      {disputes.ok ? (
        <Panel
          title="Disputes"
          description={`${disputes.data.total} in all; the newest 100 shown.`}
        >
          <DataTable
            caption="Disputes, newest first: what the charge was for, Stripe's status, the amount, the reason code, the evidence deadline, and whether it is still open."
            empty="No disputes."
            columns={[
              { key: 'against', header: 'Against' },
              { key: 'status', header: 'Status' },
              { key: 'amount', header: 'Amount', numeric: true },
              { key: 'reason', header: 'Reason', mono: true },
              { key: 'due', header: 'Evidence due' },
              { key: 'ref', header: 'Stripe', mono: true },
            ]}
            rows={disputes.data.items.map((dispute) => ({
              key: dispute.id,
              cells: {
                against: against(dispute),
                status: (
                  <span className="flex items-center gap-1">
                    <Badge mono size="sm">
                      {dispute.status}
                    </Badge>
                    {CLOSED_DISPUTE_STATUSES.includes(dispute.status) ? null : (
                      <span className="text-xs text-danger">open</span>
                    )}
                  </span>
                ),
                amount: formatMoney(dispute.amount, dispute.currency),
                reason: dispute.reason,
                due:
                  dispute.evidenceDueAt === null
                    ? '—'
                    : new Date(dispute.evidenceDueAt).toUTCString(),
                ref: dispute.stripeDisputeId,
              },
            }))}
          />
        </Panel>
      ) : (
        <ReadNotice reason={disputes.reason} />
      )}
    </>
  );
}
