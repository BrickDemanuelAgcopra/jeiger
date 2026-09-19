/**
 * One table for Money ▸ Refunds and ▸ Payouts (P77 · TASK-077b): ledger rows of
 * one type, with what they were for — a cost-share settlement's event or a
 * gift — read off the row itself, so the console needs no read per line.
 */

import { Badge, formatMoney } from '@jeiger/ui';
import type { Transaction } from '@jeiger/contracts';

import { DataTable } from '@/components/table';

/** What a ledger row was for, in words finance uses. */
export function purposeOf(row: Pick<Transaction, 'eventId' | 'giftId' | 'stream'>): string {
  if (row.giftId !== null) return 'Gift';
  if (row.eventId !== null) {
    return row.stream === 'commission_rps' ? 'RPS-loser charge' : 'Cost-share settlement';
  }
  return '—';
}

export function LedgerTable({
  rows,
  caption,
  empty,
  showFee,
}: {
  readonly rows: readonly Transaction[];
  readonly caption: string;
  readonly empty: string;
  /** Payouts carry the commission as their fee; refunds carry none. */
  readonly showFee: boolean;
}): React.JSX.Element {
  return (
    <DataTable
      caption={caption}
      empty={empty}
      columns={[
        { key: 'when', header: 'When' },
        { key: 'for', header: 'For' },
        { key: 'status', header: 'Status' },
        { key: 'amount', header: showFee ? 'Gross' : 'Amount', numeric: true },
        ...(showFee
          ? [
              { key: 'fee', header: 'Commission', numeric: true },
              { key: 'net', header: 'Transferred', numeric: true },
            ]
          : []),
        { key: 'ref', header: 'Stripe', mono: true },
      ]}
      rows={rows.map((row) => ({
        key: row.id,
        cells: {
          when: new Date(row.createdAt).toUTCString(),
          for: purposeOf(row),
          status: (
            <Badge mono size="sm">
              {row.status}
            </Badge>
          ),
          amount: formatMoney(row.amount, row.currency),
          fee: formatMoney(row.feeAmount, row.currency),
          net: formatMoney(row.amount - row.feeAmount, row.currency),
          ref: row.providerRef ?? 'not issued',
        },
      }))}
    />
  );
}
