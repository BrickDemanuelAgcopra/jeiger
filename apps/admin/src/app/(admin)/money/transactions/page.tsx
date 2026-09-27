/**
 * Money ▸ Transactions (`PAY-3`; feature map §28 "Finance dashboard &
 * consoles"; P95 · TASK-095).
 *
 * `GET /admin/finance/transactions`, one `type` at a time — the route requires
 * it, and a ledger mixing a subscription with its own refund in one list is
 * one nobody can add up. Newest first. Read-only: a refund is issued where its
 * subject lives (a gift, a settlement, an organizer's ticket page) under that
 * owner's lock, and `POST …/transactions/:id/refund` stays with those consoles.
 */

import type { Metadata } from 'next';
import { Button, Select } from '@jeiger/ui';
import { TRANSACTION_STATUSES, TRANSACTION_TYPES } from '@jeiger/contracts';

import { TransactionTable } from '@/components/money/transaction-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import { LEDGER_PAGE_SIZE, ledgerPage } from '@/lib/server/money';

export const metadata: Metadata = { title: 'Transactions' };

const PATH = '/money/transactions';

export default async function TransactionsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const type = TRANSACTION_TYPES.find((value) => value === one(params['type'])) ?? 'subscription';
  const status = TRANSACTION_STATUSES.find((value) => value === one(params['status']));
  const offset = offsetOf(one(params['offset']));
  const page = await ledgerPage({ type, status, offset });

  return (
    <>
      <PageHeader
        title="Transactions"
        description="The ledger, one kind of movement at a time. Read-only: money moves where its subject is decided."
      />
      <Panel
        title={`Type: ${type}`}
        description={
          page.ok ? pageSummary(page.data.items.length, page.data.total, 'rows') : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Select
              name="type"
              label="Type"
              defaultValue={type}
              options={TRANSACTION_TYPES.map((value) => ({ value, label: value }))}
            />
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...TRANSACTION_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      >
        {page.ok ? (
          <>
            <TransactionTable
              rows={page.data.items}
              caption={`Ledger rows of type ${type}, newest first`}
              empty={
                status === undefined
                  ? `The ledger holds no ${type} row.`
                  : `No ${type} row is ${status}.`
              }
            />
            <Pager
              path={PATH}
              params={{ type, status }}
              offset={offset}
              shown={page.data.items.length}
              total={page.data.total}
              pageSize={LEDGER_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={page.reason} />
        )}
      </Panel>
    </>
  );
}
