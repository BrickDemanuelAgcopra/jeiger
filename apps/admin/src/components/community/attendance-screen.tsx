/**
 * One §40 *RSVPs & Attendance* attendance screen (`RSVP-3`; P86c).
 *
 * *QR Check-ins* and *No-shows* are **the same list under a different
 * `?status=`** — one API route, one query builder and one preset table read by
 * both the pages and their test, which is P55's rule for several §40 screens
 * that differ only by a filter. Two copies would be two places for a column to
 * stop being shown.
 *
 * ## There is no "everybody who did not turn up"
 *
 * `rsvps.attendance` is `null` until an organizer scans or marks, and `null`
 * is the **absence of a row**, not a third status (PRD §12 q643). So *No-shows*
 * lists only people somebody explicitly marked as not having arrived; an event
 * nobody ran a scanner at produces no rows here at all, and the screen says so
 * rather than implying that everyone turned up.
 */

import { Badge, Button, Input } from '@jeiger/ui';
import type { AttendanceStatus } from '@jeiger/contracts';

import { PageHeader, Panel, ReadNotice } from '@/components/panel';
import { DataTable, Dash, pageSummary } from '@/components/table';
import { listAttendance, type AttendanceListQuery } from '@/lib/server/community';

/**
 * The two screens §40 names, as filters of one list.
 *
 * Written once, here, so "what does *No-shows* show" has one answer that both
 * the page and its test read.
 */
export const ATTENDANCE_SCREENS = {
  'qr-check-ins': { status: ['checked_in'] },
  'no-shows': { status: ['no_show'] },
} as const satisfies Record<string, AttendanceListQuery>;

export async function AttendanceScreen({
  title,
  description,
  filter,
  params,
  emptyUnfiltered,
}: {
  readonly title: string;
  readonly description: string;
  /** The screen's own fixed filter — what makes it this screen. */
  readonly filter: AttendanceListQuery;
  readonly params: Record<string, string | string[] | undefined>;
  readonly emptyUnfiltered: string;
}): Promise<React.JSX.Element> {
  const eventId = one(params['eventId']);
  const userId = one(params['userId']);

  const rows = await listAttendance({
    ...filter,
    ...(eventId === undefined ? {} : { eventId }),
    ...(userId === undefined ? {} : { userId }),
  });

  return (
    <>
      <PageHeader title={title} description={description} />

      <Panel
        title={title}
        description={
          rows.ok
            ? pageSummary(rows.data.items.length, rows.data.total, 'rows on this page')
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
            <Button type="submit" size="sm" variant="secondary">
              Filter
            </Button>
          </form>
        }
      >
        {rows.ok ? (
          <DataTable
            caption="Attendance, with the account each row is about"
            columns={[
              { key: 'who', header: 'Account' },
              { key: 'event', header: 'Event', mono: true },
              { key: 'what', header: 'Recorded' },
              { key: 'how', header: 'How' },
              { key: 'when', header: 'When', mono: true },
            ]}
            rows={rows.data.items.map((row) => ({
              key: `${row.eventId}:${row.userId}`,
              cells: {
                who:
                  row.displayName === null ? (
                    <span className="font-mono text-xs text-foreground-muted">{row.userId}</span>
                  ) : (
                    <span className="font-medium">{row.displayName}</span>
                  ),
                event: row.eventId,
                what: <Badge tone={tone(row.attendance)}>{row.attendance}</Badge>,
                // `qr`, `manual` or `bulk`. A row written before the column
                // existed has none, and a dash is the honest rendering.
                how: row.method ?? <Dash />,
                when: row.attendanceAt.slice(0, 16).replace('T', ' '),
              },
            }))}
            empty={
              eventId === undefined && userId === undefined
                ? emptyUnfiltered
                : 'No row matched that filter.'
            }
          />
        ) : (
          <ReadNotice reason={rows.reason} />
        )}
      </Panel>
    </>
  );
}

function tone(status: AttendanceStatus): 'success' | 'warning' {
  return status === 'checked_in' ? 'success' : 'warning';
}

function one(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
