/**
 * Money ▸ Tickets/Dues/Donations (`RSVP-4`, `RSVP-5`; feature map §14, §28;
 * P95 · TASK-095; dues and donations TASK-103d).
 *
 * Three panels, each over the rows of the module that owns them:
 *
 * - **Ticket payments** — the ledger's `ticket` rows (P86b). The orders they
 *   pay for are RSVPs & Attendance ▸ Tickets.
 * - **Dues payments** — `GET /admin/dues-charges`: one row per billed period
 *   (P103a), with its retries and whether the organizer has been paid it.
 * - **Donations** — `GET /admin/donations`: one row per gift (P103b), with the
 *   pledge it kept.
 *
 * ## Read-only, and why
 *
 * §14's Super Admin column gives dues "entitlement, min/max, intervals, retry
 * settings" and fundraising "feature flag, provider integration" — rules, each
 * with its own console — and no verb over one payment (ADR-150, ADR-151). A
 * refund is the organizer's decision under a row lock and an audit row, or
 * Finance's on Money ▸ Refunds. So this page imports no Server Action (the
 * P95 sweep asserts it).
 *
 * ## Ids and figures, never a name
 *
 * The API answers account ids and no display name. An anonymous donor's id
 * **is** shown: reconciling a payment is not publishing it (PRD §12 q1036).
 *
 * ## Two permissions on one page
 *
 * The section asks `permission.finance.manage` (the ledger). The dues and
 * donation lists are the rsvp module's rows under `permission.community.read`,
 * as their sibling `/admin/ticket-orders` is, so a Finance & Billing operator
 * without it sees a permission notice on those two panels and the ledger's
 * `dues`/`donation` rows on Money ▸ Transactions (PRD §12 q1049).
 *
 * ## Three filters, one URL
 *
 * Each panel's form carries the other two panels' filters as hidden fields, so
 * narrowing one list does not reset the others.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, Button, Input, Select, formatMoney } from '@jeiger/ui';
import {
  DONATION_STATUSES,
  DUES_CHARGE_STATUSES,
  TRANSACTION_STATUSES,
  type DonationStatus,
  type DuesChargeStatus,
  type DuesPayoutStatus,
} from '@jeiger/contracts';

import { TransactionTable } from '@/components/money/transaction-table';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import {
  GIVING_PAGE_SIZE,
  LEDGER_PAGE_SIZE,
  donationsPage,
  duesChargesPage,
  ledgerPage,
} from '@/lib/server/money';

export const metadata: Metadata = { title: 'Tickets/Dues/Donations' };

const PATH = '/money/tickets-dues-donations';

type Tone = 'neutral' | 'success' | 'warning' | 'danger';

function chargeTone(status: DuesChargeStatus): Tone {
  if (status === 'paid') return 'success';
  if (status === 'open') return 'warning';
  if (status === 'disputed' || status === 'charged_back') return 'danger';
  return 'neutral';
}

function donationTone(status: DonationStatus): Tone {
  if (status === 'paid') return 'success';
  if (status === 'pending') return 'warning';
  if (status === 'disputed' || status === 'charged_back' || status === 'failed') return 'danger';
  return 'neutral';
}

/** Whether the organizer has this period's money — the payout is per paid period (q1025). */
function payoutText(status: DuesPayoutStatus, paidOutAt: string | null): string {
  if (status === 'paid') return `paid out ${stamp(paidOutAt)}`;
  if (status === 'pending') return 'paying out';
  if (status === 'failed') return 'payout failed';
  return 'not yet';
}

function stamp(iso: string | null): string {
  return iso === null ? '—' : iso.slice(0, 16).replace('T', ' ');
}

const pageOf = (value: string | undefined): number => Math.max(1, Number(value ?? '1') || 1);

/** A UUID-shaped filter, or nothing — anything else would be a 400 from the API. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const idOf = (value: string | undefined): string | undefined =>
  value !== undefined && UUID.test(value.trim()) ? value.trim() : undefined;

/** The other panels' filters, so one form does not reset the rest. */
function Carry({
  values,
}: {
  readonly values: Readonly<Record<string, string | number | undefined>>;
}): React.JSX.Element {
  return (
    <>
      {Object.entries(values).map(([name, value]) =>
        value === undefined ? null : (
          <input key={name} type="hidden" name={name} value={String(value)} />
        ),
      )}
    </>
  );
}

export default async function TicketsDuesDonationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = TRANSACTION_STATUSES.find((value) => value === one(params['status']));
  const offset = offsetOf(one(params['offset']));
  const duesStatus = DUES_CHARGE_STATUSES.find((value) => value === one(params['duesStatus']));
  const duesGroup = idOf(one(params['duesGroup']));
  const duesPage = pageOf(one(params['duesPage']));
  const giftStatus = DONATION_STATUSES.find((value) => value === one(params['giftStatus']));
  const giftEvent = idOf(one(params['giftEvent']));
  const giftPage = pageOf(one(params['giftPage']));

  const [tickets, dues, gifts] = await Promise.all([
    ledgerPage({ type: 'ticket', status, offset }),
    duesChargesPage({ groupId: duesGroup, status: duesStatus, page: duesPage }),
    donationsPage({ eventId: giftEvent, status: giftStatus, page: giftPage }),
  ]);

  const ticketFilters = { status, offset: offset === 0 ? undefined : offset };
  const duesFilters = {
    duesStatus,
    duesGroup,
    duesPage: duesPage === 1 ? undefined : duesPage,
  };
  const giftFilters = {
    giftStatus,
    giftEvent,
    giftPage: giftPage === 1 ? undefined : giftPage,
  };

  return (
    <>
      <PageHeader
        title="Tickets/Dues/Donations"
        description="Money people paid to attend or support an event or a group. Read-only: a refund is the organizer’s decision on their own Money page, or Finance’s on Money ▸ Refunds."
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
            <Carry values={{ ...duesFilters, ...giftFilters }} />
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
              params={{
                status,
                ...Object.fromEntries(
                  Object.entries({ ...duesFilters, ...giftFilters }).map(([key, value]) => [
                    key,
                    value === undefined ? undefined : String(value),
                  ]),
                ),
              }}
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
          <Link href="/rsvps-attendance/tickets" className="text-link underline underline-offset-2">
            RSVPs &amp; Attendance ▸ Tickets
          </Link>
          . There is no ticket commission: an organizer is paid the face value after discounts and
          refunds.
        </p>
      </Panel>

      <Panel
        title="Dues payments"
        description={
          dues.ok
            ? pageSummary(dues.data.items.length, dues.data.total, 'billed periods')
            : undefined
        }
        actions={
          <form className="flex flex-wrap items-end gap-2" data-testid="dues-filter">
            <Carry values={{ ...ticketFilters, ...giftFilters }} />
            <Input
              name="duesGroup"
              label="Group"
              defaultValue={duesGroup ?? ''}
              placeholder="Group id"
            />
            <Select
              name="duesStatus"
              label="Status"
              defaultValue={duesStatus ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...DUES_CHARGE_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Input
              name="duesPage"
              label="Page"
              type="number"
              min={1}
              defaultValue={String(duesPage)}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      >
        {dues.ok ? (
          <DataTable
            caption={`Membership dues periods, newest first, ${GIVING_PAGE_SIZE} to a page`}
            columns={[
              { key: 'group', header: 'Group', mono: true },
              { key: 'payer', header: 'Member', mono: true },
              { key: 'status', header: 'Status' },
              { key: 'period', header: 'Period', mono: true },
              { key: 'amount', header: 'Dues', numeric: true },
              { key: 'fee', header: 'Fee', numeric: true },
              { key: 'refunded', header: 'Refunded', numeric: true },
              { key: 'attempts', header: 'Attempts', numeric: true },
              { key: 'payout', header: 'Organizer paid' },
            ]}
            rows={dues.data.items.map((charge) => ({
              key: charge.id,
              cells: {
                group: charge.groupId,
                payer: charge.payerUserId ?? <Dash />,
                status: <Badge tone={chargeTone(charge.status)}>{charge.status}</Badge>,
                period: `${charge.periodStart.slice(0, 10)} → ${charge.periodEnd.slice(0, 10)}`,
                amount: formatMoney(charge.amountMinor, charge.currency),
                /*
                 * The member-side `dues_fee`, which is JEIGER's and never in the
                 * organizer's payout. A dash for nought: an exempt member's fee
                 * is never resolved (q651), and neither is a region with no row.
                 */
                fee:
                  charge.feeMinor === 0 ? <Dash /> : formatMoney(charge.feeMinor, charge.currency),
                refunded:
                  charge.refundedMinor === 0 ? (
                    <Dash />
                  ) : (
                    formatMoney(charge.refundedMinor, charge.currency)
                  ),
                attempts: charge.attempts,
                payout: payoutText(charge.payoutStatus, charge.paidOutAt),
              },
            }))}
            empty={
              duesStatus === undefined && duesGroup === undefined && duesPage === 1
                ? 'Nobody has been billed membership dues yet.'
                : 'No dues payment matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={dues.reason} />
        )}
        <p className="pt-3 text-sm text-foreground-muted">
          A group charges dues where the <span className="font-mono">member_dues</span> flag is on
          and a plan grants <span className="font-mono">group.dues</span> (
          <Link
            href="/subscriptions/entitlements"
            className="text-link underline underline-offset-2"
          >
            Subscriptions ▸ Entitlements
          </Link>
          ). The amount bounds, intervals, trial length and retry schedule are the{' '}
          <span className="font-mono">dues.*</span> rows in{' '}
          <Link href="/system/global-settings" className="text-link underline underline-offset-2">
            Central Settings
          </Link>
          ; the fee is the <span className="font-mono">dues_fee</span> stream. Each paid period is
          paid out to the group’s Primary Organizer on its own, and can be refunded by them until
          then.
        </p>
      </Panel>

      <Panel
        title="Donations"
        description={
          gifts.ok ? pageSummary(gifts.data.items.length, gifts.data.total, 'gifts') : undefined
        }
        actions={
          <form className="flex flex-wrap items-end gap-2" data-testid="donations-filter">
            <Carry values={{ ...ticketFilters, ...duesFilters }} />
            <Input
              name="giftEvent"
              label="Event"
              defaultValue={giftEvent ?? ''}
              placeholder="Event id"
            />
            <Select
              name="giftStatus"
              label="Status"
              defaultValue={giftStatus ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...DONATION_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Input
              name="giftPage"
              label="Page"
              type="number"
              min={1}
              defaultValue={String(giftPage)}
            />
            <Button type="submit" size="sm" variant="secondary">
              Show
            </Button>
          </form>
        }
      >
        {gifts.ok ? (
          <DataTable
            caption={`Donations, newest first, ${GIVING_PAGE_SIZE} to a page`}
            columns={[
              { key: 'event', header: 'Event', mono: true },
              { key: 'donor', header: 'Donor', mono: true },
              { key: 'status', header: 'Status' },
              { key: 'amount', header: 'Gift', numeric: true },
              { key: 'fee', header: 'Fee', numeric: true },
              { key: 'refunded', header: 'Refunded', numeric: true },
              { key: 'pledge', header: 'Kept a pledge' },
              { key: 'when', header: 'Paid', mono: true },
            ]}
            rows={gifts.data.items.map((gift) => ({
              key: gift.id,
              cells: {
                event: gift.eventId,
                donor: (
                  <span className="flex flex-col">
                    <span>{gift.donorUserId ?? <Dash />}</span>
                    {gift.anonymous ? (
                      <span className="font-sans text-xs text-foreground-muted">
                        anonymous to the public
                      </span>
                    ) : null}
                  </span>
                ),
                status: <Badge tone={donationTone(gift.status)}>{gift.status}</Badge>,
                amount: formatMoney(gift.amountMinor, gift.currency),
                fee: gift.feeMinor === 0 ? <Dash /> : formatMoney(gift.feeMinor, gift.currency),
                refunded:
                  gift.refundedMinor === 0 ? (
                    <Dash />
                  ) : (
                    formatMoney(gift.refundedMinor, gift.currency)
                  ),
                pledge: gift.pledgeId === null ? <Dash /> : 'yes',
                when: gift.paidAt === null ? <Dash /> : stamp(gift.paidAt),
              },
            }))}
            empty={
              giftStatus === undefined && giftEvent === undefined && giftPage === 1
                ? 'Nobody has given to a campaign yet.'
                : 'No donation matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={gifts.reason} />
        )}
        <p className="pt-3 text-sm text-foreground-muted">
          Campaigns run where the <span className="font-mono">fundraising</span> flag is on and a
          plan grants <span className="font-mono">event.create.fundraising</span>. The{' '}
          <span className="font-mono">donation_fee</span> stream ships with no fee row, so it
          charges nothing until one is written. A campaign is paid out once, after it closes, and a
          gift can be refunded by the organizer until then.
        </p>
      </Panel>
    </>
  );
}
