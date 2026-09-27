/**
 * The ledger as a table, any type (`PAY-3`; P95 · TASK-095).
 *
 * P77's `LedgerTable` names a row's purpose from `eventId`/`giftId`, which is
 * right for refunds and payouts and wrong for a ticket (whose `eventId` would
 * read "Cost-share settlement"). This one names what the ledger itself says —
 * the type, the fee stream, the surface and the region — and nobody by name:
 * `payerId` is an account id, and an operator who needs the person has Users.
 */

import { Badge, formatMoney } from '@jeiger/ui';
import type { Transaction } from '@jeiger/contracts';

import { DataTable, Dash } from '@/components/table';

export function TransactionTable({
  rows,
  caption,
  empty,
}: {
  readonly rows: readonly Transaction[];
  readonly caption: string;
  readonly empty: string;
}): React.JSX.Element {
  return (
    <DataTable
      caption={caption}
      empty={empty}
      columns={[
        { key: 'when', header: 'When (UTC)', mono: true },
        { key: 'type', header: 'Type', mono: true },
        { key: 'stream', header: 'Stream', mono: true },
        { key: 'where', header: 'Surface · region', mono: true },
        { key: 'status', header: 'Status' },
        { key: 'amount', header: 'Amount', numeric: true },
        { key: 'fee', header: 'JEIGER fee', numeric: true },
        { key: 'refunded', header: 'Refunded', numeric: true },
        { key: 'ref', header: 'Provider ref', mono: true },
      ]}
      rows={rows.map((row) => ({
        key: row.id,
        cells: {
          when: row.createdAt.slice(0, 16).replace('T', ' '),
          type: row.type,
          stream: row.stream ?? <Dash />,
          where: `${row.surface} · ${row.region ?? '—'}`,
          status: (
            <Badge mono size="sm">
              {row.status}
            </Badge>
          ),
          amount: formatMoney(row.amount, row.currency),
          fee: row.feeAmount === 0 ? <Dash /> : formatMoney(row.feeAmount, row.currency),
          refunded:
            row.refundedAmount === 0 ? <Dash /> : formatMoney(row.refundedAmount, row.currency),
          ref: row.providerRef ?? <Dash />,
        },
      }))}
    />
  );
}
