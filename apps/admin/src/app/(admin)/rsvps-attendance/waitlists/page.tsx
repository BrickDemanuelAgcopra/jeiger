/**
 * RSVPs & Attendance ▸ Waitlists (`RSVP-2`, feature map §14 row 2, §40; P86c).
 *
 * Every queue entry on the platform, newest first, filtered by event, by
 * account or by status.
 *
 * ## Read-only, and the rules are somewhere else
 *
 * §14's Super Admin column for this row names three things and no verb over an
 * entry: the `event_waitlist` flag, the organizer's own `waitlist_enabled`,
 * and the weighting `rsvp.waitlist_priority_bonus_minutes`. Each has a console
 * that owns it, and each is linked below. Offering a place, reordering the
 * line and taking somebody off it are the **organizer's** decisions, made
 * under a row lock and written to `admin_audit`; a console that made them from
 * here would be a transition with no honest actor (the P55 rule).
 *
 * ## The position column is deliberately absent
 *
 * `AdminWaitlistEntrySchema` carries `positionOverride` — what an organizer
 * decided — and **not** `position`, which is the place in the line and is
 * computed per event by `eventWaitlistLine`. A number here would be a place in
 * a queue this list is not showing.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge, Button, Input, Select } from '@jeiger/ui';
import { EVENT_WAITLIST_STATUSES, type EventWaitlistStatus } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { listWaitlists } from '@/lib/server/community';

export const metadata: Metadata = { title: 'Waitlists' };

function tone(status: EventWaitlistStatus): 'neutral' | 'success' | 'warning' {
  if (status === 'claimed') return 'success';
  if (status === 'waiting' || status === 'offered') return 'warning';
  return 'neutral';
}

export default async function WaitlistsPage({
  searchParams,
}: {
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const params = await searchParams;
  const eventId = one(params['eventId']);
  const userId = one(params['userId']);
  const status = EVENT_WAITLIST_STATUSES.find((value) => value === one(params['status']));

  const entries = await listWaitlists({
    ...(eventId === undefined ? {} : { eventId }),
    ...(userId === undefined ? {} : { userId }),
    ...(status === undefined ? {} : { status: [status] }),
  });

  return (
    <>
      <PageHeader
        title="Waitlists"
        description="Who is queueing for a place, and who has been offered one. Read-only: offering, reordering and removing are the organizer’s decisions, taken under a row lock and written to the audit trail."
      />

      <Panel
        title="Waitlist entries"
        description={
          entries.ok
            ? pageSummary(entries.data.items.length, entries.data.total, 'entries on this page')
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
              name="userId"
              label="Account"
              defaultValue={userId ?? ''}
              placeholder="Account id"
            />
            <Select
              name="status"
              label="Status"
              defaultValue={status ?? ''}
              options={[
                { value: '', label: '— any —' },
                ...EVENT_WAITLIST_STATUSES.map((value) => ({ value, label: value })),
              ]}
            />
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {entries.ok ? (
          <DataTable
            caption="Waitlist entries, with the account that joined each queue"
            columns={[
              { key: 'who', header: 'Account' },
              { key: 'event', header: 'Event', mono: true },
              { key: 'status', header: 'Status' },
              { key: 'party', header: 'Party', numeric: true },
              { key: 'priority', header: 'Weighted' },
              { key: 'override', header: 'Organizer’s place', numeric: true },
              { key: 'joined', header: 'Joined', mono: true },
              { key: 'claim', header: 'Claim by', mono: true },
            ]}
            rows={entries.data.items.map((entry) => ({
              key: entry.id,
              cells: {
                who:
                  entry.displayName === null ? (
                    <span className="font-mono text-xs text-foreground-muted">{entry.userId}</span>
                  ) : (
                    <span className="font-medium">{entry.displayName}</span>
                  ),
                event: entry.eventId,
                status: <Badge tone={tone(entry.status)}>{entry.status}</Badge>,
                party: entry.guests + 1,
                // `waitlist.priority` as it resolved at the last pass. It ships
                // doing nothing: the bonus is `0` until an operator sets one.
                priority: entry.priority ? 'yes' : <Dash />,
                override: entry.positionOverride ?? <Dash />,
                joined: entry.joinedAt.slice(0, 16).replace('T', ' '),
                claim:
                  entry.claimExpiresAt === null ? (
                    <Dash />
                  ) : (
                    entry.claimExpiresAt.slice(0, 16).replace('T', ' ')
                  ),
              },
            }))}
            empty={
              eventId === undefined && userId === undefined && status === undefined
                ? 'Nobody has joined a waitlist yet.'
                : 'No entry matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={entries.reason} />
        )}
      </Panel>

      <Panel title="Where the rules are">
        <p className="text-sm text-foreground-muted">
          A waitlist exists on an event only where the{' '}
          <Link href="/system/feature-flags" className="underline underline-offset-2">
            <span className="font-mono">event_waitlist</span> flag
          </Link>{' '}
          is on <em>and</em> the organizer has turned one on for that event — two switches, not
          three, and “auto, capacity trigger” is the refusal you get for joining a queue on an event
          that still has room. The order the queue is offered in is first come, first served plus{' '}
          <span className="font-mono">rsvp.waitlist_priority_bonus_minutes</span>, which ships at{' '}
          <strong>0</strong>, and the claim window is{' '}
          <span className="font-mono">rsvp.waitlist_claim_window_minutes</span>; both are{' '}
          <Link href="/system/global-settings" className="underline underline-offset-2">
            config rows
          </Link>
          . The perk itself is the <span className="font-mono">waitlist.priority</span> cell on{' '}
          <Link href="/subscriptions/entitlements" className="underline underline-offset-2">
            Subscriptions ▸ Entitlements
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
