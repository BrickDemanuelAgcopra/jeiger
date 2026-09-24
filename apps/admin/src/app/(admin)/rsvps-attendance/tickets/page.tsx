/**
 * RSVPs & Attendance ▸ Tickets (`RSVP-4`, feature map §14 row 5, §40; P86c).
 *
 * Every ticket order on the platform, newest first.
 *
 * ## Read-only, and each of §14's four rules has its own console
 *
 * §14 gives the Super Admin "pricing min/max, fee engine, gateway, refund
 * workflow, payout & dispute mgmt" — four rules and a workflow, and not a verb
 * over one order (ADR-104 §10). The price bounds are a config row, the fee is
 * `fee_schedule`, a dispute is Money ▸ Disputes, and a **refund is the
 * organizer's decision**, made on their own Money page under a row lock and
 * written to `admin_audit`.
 *
 * ## No buyer is named
 *
 * `AdminTicketOrderSchema` carries `buyerUserId` and no display name and no
 * address: this list exists to answer "what happened to this order", and an
 * operator who needs to know who bought it has Users.
 *
 * ## It pages by page number
 *
 * Alone among this console's lists — `AdminTicketQueryDto` takes `page`, not
 * `limit`/`offset`. Worth stating because the sibling screens do not, and a
 * reader who assumed otherwise would build a paginator that silently always
 * showed page one.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { TICKET_ORDER_STATUSES, type TicketOrderStatus } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { listTicketOrders } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Ticket orders' };

function tone(status: TicketOrderStatus): 'neutral' | 'success' | 'warning' | 'danger' {
  if (status === 'paid') return 'success';
  if (status === 'pending') return 'warning';
  if (status === 'disputed' || status === 'charged_back') return 'danger';
  return 'neutral';
}

/** Integer minor units, rendered with the order's own currency. */
function money(minor: number, currency: string): string {
  return `${(minor / 100).toFixed(2)} ${currency}`;
}

export default async function TicketOrdersPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const eventId = one(params['eventId']);
  const buyerUserId = one(params['buyerUserId']);
  const status = TICKET_ORDER_STATUSES.find((value) => value === one(params['status']));
  const page = Math.max(1, Number(one(params['page']) ?? '1') || 1);

  const orders = await listTicketOrders({
    ...(eventId === undefined ? {} : { eventId }),
    ...(buyerUserId === undefined ? {} : { buyerUserId }),
    ...(status === undefined ? {} : { status: [status] }),
    page,
  });

  return (
    <>
      <PageHeader
        title="Ticket orders"
        description="Every order for a paid event, newest first. Read-only: a refund is the organizer’s decision on their own Money page, the price bounds and the fee are config and fee-schedule rows, and a dispute is Money ▸ Disputes."
      />

      <Panel
        title="Orders"
        description={
          orders.ok
            ? pageSummary(orders.data.items.length, orders.data.total, 'orders on this page')
            : undefined
        }
        actions={
          <form className="flex items-end gap-2">
            <Input
              name="eventId"
              label="Event"
              defaultValue={eventId ?? ''}
              placeholder="Event id"
            />
            <Input
              name="buyerUserId"
              label="Buyer"
              defaultValue={buyerUserId ?? ''}
              placeholder="Account id"
            />
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...TICKET_ORDER_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Input name="page" label="Page" type="number" min={1} defaultValue={String(page)} />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {orders.ok ? (
          <DataTable
            caption="Ticket orders, with the event each one is for"
            columns={[
              { key: 'event', header: 'Event' },
              { key: 'buyer', header: 'Buyer', mono: true },
              { key: 'status', header: 'Status' },
              { key: 'quantity', header: 'Tickets', numeric: true },
              { key: 'total', header: 'Total', numeric: true },
              { key: 'fee', header: 'Service fee', numeric: true },
              { key: 'refunded', header: 'Refunded', numeric: true },
              { key: 'promo', header: 'Code', mono: true },
              { key: 'when', header: 'Ordered', mono: true },
            ]}
            rows={orders.data.items.map((order) => ({
              key: order.id,
              cells: {
                event:
                  order.eventTitle === null ? (
                    <span className="font-mono text-xs text-foreground-muted">{order.eventId}</span>
                  ) : (
                    <span className="font-medium">{order.eventTitle}</span>
                  ),
                buyer: order.buyerUserId ?? <Dash />,
                status: <Badge tone={tone(order.status)}>{order.status}</Badge>,
                quantity: order.quantity,
                total: money(order.totalMinor, order.currency),
                /*
                 * The buyer-side `ticket_fee`, which is JEIGER's: it is not
                 * the organizer's money and is not in their payout, because
                 * there is no ticket commission (PRD §12 q646).
                 *
                 * A dash rather than `0.00`, and the row cannot say which of
                 * the two nothings it is — an exempt buyer's fee is never
                 * resolved at all (q651) and a fee schedule with no rate for
                 * this region resolves to nothing either. `feeExempt` is on
                 * the buyer's own order and deliberately not on this list.
                 */
                fee:
                  order.serviceFeeMinor === 0 ? (
                    <Dash />
                  ) : (
                    money(order.serviceFeeMinor, order.currency)
                  ),
                refunded:
                  order.refundedMinor === 0 ? <Dash /> : money(order.refundedMinor, order.currency),
                promo: order.promoCode ?? <Dash />,
                when: order.createdAt.slice(0, 16).replace('T', ' '),
              },
            }))}
            empty={
              eventId === undefined &&
              buyerUserId === undefined &&
              status === undefined &&
              page === 1
                ? 'Nobody has bought a ticket yet.'
                : 'No order matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={orders.reason} />
        )}
      </Panel>

      <Panel title="Where the rules are">
        <p className="text-sm text-foreground-muted">
          Tickets are on sale only where the{' '}
          <Link href="/system/feature-flags" className="underline underline-offset-2">
            <span className="font-mono">event_ticketing</span> flag
          </Link>{' '}
          is on and a plan grants <span className="font-mono">event.ticketing</span> on{' '}
          <Link href="/subscriptions/entitlements" className="underline underline-offset-2">
            Subscriptions ▸ Entitlements
          </Link>
          . What a ticket may cost is <span className="font-mono">ticket.price_limits</span>, a{' '}
          <Link href="/system/global-settings" className="underline underline-offset-2">
            config row that ships unset
          </Link>{' '}
          — until somebody writes one, any price the schema allows is accepted. The service fee is
          the <span className="font-mono">ticket_fee</span> stream in the fee schedule, waived for a
          buyer whose plan grants <span className="font-mono">fee.exempt</span>. There is{' '}
          <strong>no ticket commission</strong>, so an organizer is paid the face value after
          discounts and refunds; what came back is{' '}
          <Link href="/money/refunds" className="underline underline-offset-2">
            Money ▸ Refunds
          </Link>{' '}
          and{' '}
          <Link href="/money/disputes" className="underline underline-offset-2">
            Money ▸ Disputes
          </Link>
          .
        </p>
      </Panel>
    </>
  );
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
