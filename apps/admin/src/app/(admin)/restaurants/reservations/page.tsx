/**
 * Restaurants ▸ Reservations (`RST-1`; feature map §22 row "Reservations";
 * P95 · TASK-095).
 *
 * `GET /admin/restaurant/reservations`, newest first, filtered by status, one
 * restaurant, and an **overlap** window (`from` = ending after, `to` =
 * starting before). No guest contact is on the wire; the guest's name and
 * special requests are, and are shown because a dispute about a booking is
 * about exactly those.
 *
 * A late-cancel or no-show fee is **recorded, never charged** (PRD §12 q537):
 * the fee column is what the policy said, not money that moved.
 */

import type { Metadata } from 'next';
import { Badge, Button, Input, Select, formatMoney } from '@jeiger/ui';
import { RESERVATION_STATUSES } from '@jeiger/contracts';

import { SettingsScreen } from '@/components/config/settings-screen';
import { EditorLink, Facts, Key } from '@/components/dating/rule-panels';
import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { Pager, one } from '@/components/pager';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { offsetOf } from '@/lib/page-queues';
import { can } from '@/lib/operator';
import { RESTAURANT_CONSOLES, dayFilterOf } from '@/lib/restaurant-consoles';
import { listConfig } from '@/lib/server/config';
import { listReservations, RESTAURANT_PAGE_SIZE, restaurantRules } from '@/lib/server/restaurant';
import { currentSession } from '@/lib/server/roles';

export const metadata: Metadata = { title: 'Reservations' };

const PATH = '/restaurants/reservations';

export default async function ReservationsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const status = RESERVATION_STATUSES.find((value) => value === one(params['status']));
  const businessId = one(params['businessId'])?.trim() || undefined;
  const from = dayFilterOf(one(params['from']));
  const to = dayFilterOf(one(params['to']));
  const offset = offsetOf(one(params['offset']));
  const [session, reservations, rules, settings] = await Promise.all([
    currentSession(),
    listReservations({ status, businessId, from, to, offset }),
    restaurantRules(),
    listConfig(),
  ]);
  const filtered = [status, businessId, from, to].some((value) => value !== undefined);

  return (
    <>
      <PageHeader
        title="Reservations"
        description="Every table booking on the platform. Read-only: a booking is the restaurant's and the guest's to change."
      />
      <Panel
        title="Reservations"
        description={
          reservations.ok
            ? pageSummary(reservations.data.items.length, reservations.data.total, 'reservations')
            : undefined
        }
        actions={
          <form className="flex flex-wrap items-end gap-2">
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...RESERVATION_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Input name="businessId" label="Restaurant" defaultValue={businessId ?? ''} mono />
            <Input name="from" label="Ending after" type="date" defaultValue={from ?? ''} />
            <Input name="to" label="Starting before" type="date" defaultValue={to ?? ''} />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {reservations.ok ? (
          <>
            <DataTable
              caption="Reservations, newest first"
              empty={
                filtered ? 'No reservation matched that filter.' : 'Nobody has booked a table yet.'
              }
              columns={[
                { key: 'restaurant', header: 'Restaurant' },
                { key: 'when', header: 'When (UTC)', mono: true },
                { key: 'party', header: 'Party', numeric: true },
                { key: 'guest', header: 'Guest' },
                { key: 'status', header: 'Status' },
                { key: 'source', header: 'From', mono: true },
                { key: 'fee', header: 'Fee recorded', numeric: true },
                { key: 'code', header: 'Code', mono: true },
              ]}
              rows={reservations.data.items.map((reservation) => ({
                key: reservation.id,
                cells: {
                  restaurant: reservation.businessName,
                  when: `${reservation.startsAt.slice(0, 16).replace('T', ' ')} → ${reservation.endsAt.slice(11, 16)}`,
                  party: reservation.partySize,
                  guest: reservation.guestName ?? <Dash />,
                  status: (
                    <Badge mono size="sm">
                      {reservation.status}
                    </Badge>
                  ),
                  source: reservation.source,
                  fee:
                    reservation.feeDueMinor === null || reservation.feeCurrency === null ? (
                      <Dash />
                    ) : (
                      formatMoney(reservation.feeDueMinor, reservation.feeCurrency)
                    ),
                  code: reservation.code,
                },
              }))}
            />
            <Pager
              path={PATH}
              params={{ status, businessId, from, to }}
              offset={offset}
              shown={reservations.data.items.length}
              total={reservations.data.total}
              pageSize={RESTAURANT_PAGE_SIZE}
            />
          </>
        ) : (
          <ReadNotice reason={reservations.reason} />
        )}
      </Panel>

      <Panel title="Booking rules in force" description="Global; a region row overrides it there.">
        {rules.ok ? (
          <>
            <Facts
              items={[
                ['Minimum notice', `${rules.data.bookingRules.minNoticeMinutes} minutes`],
                ['Furthest ahead', `${rules.data.bookingRules.maxDaysAhead} days`],
                ['Slot interval', `${rules.data.intervalMinutes} minutes`],
                ['Largest party', String(rules.data.maxPartySize)],
                ['A hold lasts', `${rules.data.holdMinutes} minutes`],
                ['Live holds per person', String(rules.data.bookingRules.maxLiveHoldsPerUser)],
                ['Upcoming per person', String(rules.data.bookingRules.maxUpcomingPerUser)],
                [
                  'Reminders before',
                  rules.data.reminderOffsetsMinutes.map((m) => `${m} min`).join(', ') || '—',
                ],
                ['No-show after', `${rules.data.noShowGraceMinutes} minutes`],
                ['Partner providers', rules.data.partnerProviders.join(', ') || 'none (q538)'],
              ]}
            />
            <p className="pt-3 text-sm text-foreground-muted">
              Reservations run where the <Key>{rules.data.flagKey}</Key> flag is on (
              <EditorLink href="/system/feature-flags">Feature Flags</EditorLink>) and the
              restaurant&rsquo;s plan grants <Key>{rules.data.featureKeys[0]}</Key> (
              <EditorLink href="/subscriptions/entitlements">Entitlements</EditorLink>); the
              restaurant manages them with <Key>{rules.data.permission}</Key>. A fee is recorded
              against the policy the guest agreed to and is never charged (PRD §12 q537).
            </p>
          </>
        ) : (
          <ReadNotice reason={rules.reason} />
        )}
      </Panel>

      <SettingsScreen
        settings={settings}
        canEdit={can(session, 'permission.config.edit')}
        keys={RESTAURANT_CONSOLES.reservations.keys}
        emptyMessage="The reservation rows are not in the catalogue this API serves."
      />
    </>
  );
}
