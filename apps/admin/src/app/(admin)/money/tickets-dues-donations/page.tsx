/**
 * Money ▸ Tickets/Dues/Donations (`RSVP-4`, `RSVP-5`; feature map §14, §28;
 * P95 · TASK-095).
 *
 * Tickets exist (P86b): the ledger's `ticket` rows are here, and the orders
 * they pay for — with the buyer's quantity, discount and refunds — are RSVPs &
 * Attendance ▸ Tickets. **Dues and donations do not exist yet**: membership
 * dues and fundraising are `RSVP-5`, TASK-103, and the ledger's `dues` type
 * and the `dues_fee` stream are catalogue entries nothing writes. The page
 * names that task rather than drawing an empty table that would read as
 * "nobody has ever paid dues".
 */

import type { Metadata } from 'next';
import { Button, Select } from '@jeiger/ui';
import { TRANSACTION_STATUSES } from '@jeiger/contracts';

import { PlannedPanel } from '@/components/ai/ai-panels';
import { EditorLink } from '@/components/dating/rule-panels';
import { TransactionTable } from '@/components/money/transaction-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import { LEDGER_PAGE_SIZE, ledgerPage } from '@/lib/server/money';

export const metadata: Metadata = { title: 'Tickets/Dues/Donations' };

const PATH = '/money/tickets-dues-donations';

export default async function TicketsDuesDonationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = TRANSACTION_STATUSES.find((value) => value === one(params['status']));
  const offset = offsetOf(one(params['offset']));
  const tickets = await ledgerPage({ type: 'ticket', status, offset });

  return (
    <>
      <PageHeader
        title="Tickets/Dues/Donations"
        description="Money people paid to attend or support an event or a group."
      />
      <Panel
        title="Ticket payments"
        description={
          tickets.ok
            ? pageSummary(tickets.data.items.length, tickets.data.total, 'ticket payments')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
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
        {tickets.ok ? (
          <>
            <TransactionTable
              rows={tickets.data.items}
              caption="Ticket payments in the ledger, newest first"
              empty={
                status === undefined
                  ? 'Nobody has paid for a ticket yet.'
                  : `No ticket payment is ${status}.`
              }
            />
            <Pager
              path={PATH}
              params={{ status }}
              offset={offset}
              shown={tickets.data.items.length}
              total={tickets.data.total}
              pageSize={LEDGER_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={tickets.reason} />
        )}
        <p className="pt-3 text-sm text-foreground-muted">
          The orders these pay for — quantities, discount codes, the service fee and what was
          refunded — are{' '}
          <EditorLink href="/rsvps-attendance/tickets">RSVPs &amp; Attendance ▸ Tickets</EditorLink>
          . There is no ticket commission: an organizer is paid the face value after discounts and
          refunds.
        </p>
      </Panel>
      <PlannedPanel title="Dues and donations" task="TASK-103">
        Membership dues and fundraising campaigns are <span className="font-mono">RSVP-5</span>. The
        ledger already has a <span className="font-mono">dues</span> type and the fee schedule a{' '}
        <span className="font-mono">dues_fee</span> stream, but nothing charges either yet, so there
        is nothing to list.
      </PlannedPanel>
    </>
  );
}
