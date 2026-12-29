/**
 * The floor (P97c · `RST-2`; feature map §22 row 3 "Full FOH console": tables,
 * floor plans, assignment, statuses, course status, server sections, party
 * management).
 *
 * ## One instant, the server's
 *
 * The API answers the floor with its own `now`, and everything this page
 * derives — which tables are reserved at this moment, which bookings may still
 * be set aside for, whose slot has ended — is derived for that instant and
 * never the tablet's clock (the P81b rule). "Reserved" is not a status
 * (ADR-130 §1): it is `tableBookingsAt` over the assignments read here.
 *
 * ## Five reads, each one's own notice
 *
 * The floor, today's assignments, today's book, the line and today's venue
 * bookings. A failed read of any but the floor removes only what it fed (the
 * seat form's bookings, the assignment picker's events), because a host with
 * guests in the doorway can still seat a walk-in when the book is slow to
 * answer.
 *
 * ## Nothing here polls
 *
 * The floor changes when somebody acts on it, and every act re-renders the
 * page (`refresh()`); a console that redrew itself on a timer would move a
 * table out from under a finger, the waitlist page's reason.
 */

import type { Metadata } from 'next';
import Link from 'next/link';
import type { Route } from 'next';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';

import { RotationPanel } from '@/components/floor/rotation-panel';
import { GUEST_NOTE_MAX } from '@jeiger/contracts';
import { Badge } from '@jeiger/ui';

import { CsrfField } from '@/components/csrf-field';
import { FloorMap, type FloorMapCopy } from '@/components/floor/floor-map';
import { VisitNoteForm } from '@/components/guest-manager/guest-manager-forms';
import {
  AssignForm,
  AssignmentRow,
  SeatPartyForm,
  TableControls,
  type AssignCopy,
} from '@/components/floor/floor-controls';
import { EmptyNotice, PageHeader, Panel, ReadNotice } from '@/components/panel';
import { PermissionRequired } from '@/components/section';
import { ReservationTabs } from '@/components/reservations/reservation-tabs';
import {
  activePlans,
  assignableBookings,
  assignableVenueBookings,
  floorTableViews,
  isSeatable,
  keyLabel,
  partyValue,
  planFromParam,
  seatableBookings,
  seatableParties,
  statusCounts,
  tableHostActionsFor,
  type FloorTableView,
} from '@/lib/floor';
import { can } from '@/lib/membership';
import { bookingsOnDay, todayAt, windowOfDay } from '@/lib/reservation-day';
import { reservationTabPath } from '@/lib/reservation-nav';
import { businessDetail } from '@/lib/server/business';
import { floorAssignments, floorRotation, floorState } from '@/lib/server/floor';
import { membership } from '@/lib/server/memberships';
import { reservations, waitlistLine } from '@/lib/server/restaurant';
import { venueBookings } from '@/lib/server/venue-bookings';

const MANAGE = 'permission.reservation.manage';

/** The badge beside a chosen table, matching the map's fills. */
const STATUS_TONE = {
  available: 'success',
  seated: 'uv',
  cleaning: 'warning',
  blocked: 'danger',
} as const;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('reservations');
  return { title: t('tabs.floor') };
}

export default async function FloorPage({
  params,
  searchParams,
}: {
  readonly params: Promise<{ businessId: string }>;
  readonly searchParams: Promise<Record<string, string | string[] | undefined>>;
}): Promise<React.JSX.Element> {
  const [{ businessId }, query, t, tAll, format] = await Promise.all([
    params,
    searchParams,
    getTranslations('reservations'),
    getTranslations(),
    getFormatter(),
  ]);

  const mine = await membership(businessId);
  if (mine === undefined) notFound();
  if (!can(mine, MANAGE)) return <PermissionRequired permission={MANAGE} />;

  const floorPath = reservationTabPath(businessId, 'floor');
  const plansPath = reservationTabPath(businessId, 'floor-plans');

  const [state, detail, rotation] = await Promise.all([
    floorState(businessId),
    businessDetail(businessId),
    // TASK-331 · whose turn it is. Its own read: the floor's shape is not widened.
    floorRotation(businessId),
  ]);
  const zone = (detail.ok ? detail.data.timezone : null) ?? 'UTC';

  const header = (
    <>
      <PageHeader title={t('tabs.floor')} description={t('floor.subtitle')} />
      <ReservationTabs businessId={businessId} active="floor" />
    </>
  );

  if (!state.ok) {
    return (
      <>
        {header}
        <Panel title={t('tabs.floor')}>
          <ReadNotice reason={state.reason} />
        </Panel>
      </>
    );
  }

  const floor = state.data;
  const plans = activePlans(floor.plans);
  const plan = planFromParam(floor.plans, param(query['plan']));

  if (plan === null) {
    return (
      <>
        {header}
        <Panel title={t('floor.noPlans')}>
          <p className="text-sm">
            {t('floor.noPlansBody')}{' '}
            <Link
              href={plansPath as Route}
              className="text-link underline underline-offset-2"
              data-testid="floor-open-plans"
            >
              {t('tabs.floorPlans')}
            </Link>
          </p>
        </Panel>
      </>
    );
  }

  /* ------------------------------------------------ the instant and its day */

  const now = new Date(floor.now);
  const today = windowOfDay(todayAt(zone, now), zone);
  const [assigned, book, line, venue] = await Promise.all([
    floorAssignments(businessId, { from: now.toISOString(), to: today.to }),
    reservations(businessId, today),
    waitlistLine(businessId),
    venueBookings(businessId, { status: 'accepted', from: now.toISOString(), to: today.to }),
  ]);
  const assignments = assigned.ok ? assigned.data : [];
  const todays = book.ok ? bookingsOnDay(book.data.items, todayAt(zone, now), zone) : [];

  const time = (iso: string): string =>
    format.dateTime(new Date(iso), { timeZone: zone, hour: '2-digit', minute: '2-digit' });
  const courseLabels = labels(tAll, 'courses', floor.courseStatuses);
  const statusLabel = {
    available: t('floor.statuses.available'),
    seated: t('floor.statuses.seated'),
    cleaning: t('floor.statuses.cleaning'),
    blocked: t('floor.statuses.blocked'),
  };

  const views = floorTableViews(floor, plan.id, assignments, now);
  const counts = statusCounts(views.map((view) => view.table));
  const tableHref = (tableId: string): string =>
    `${floorPath}?plan=${encodeURIComponent(plan.id)}&table=${encodeURIComponent(tableId)}`;

  const describe = (view: FloorTableView): string => {
    const parts = [
      t('floor.describe.base', {
        label: view.table.label,
        status: statusLabel[view.table.status],
        min: view.table.minCovers,
        max: view.table.maxCovers,
      }),
    ];
    if (view.section !== null) parts.push(t('floor.describe.section', { name: view.section.name }));
    if (view.seating !== null) {
      parts.push(
        t('floor.describe.seated', {
          count: view.seating.partySize,
          time: time(view.seating.seatedAt),
        }),
      );
      if (view.seating.courseStatus !== null) {
        parts.push(
          t('floor.describe.course', {
            course: keyLabel(view.seating.courseStatus, courseLabels),
          }),
        );
      }
    }
    if (view.bookings.current !== null) {
      parts.push(t('floor.describe.reservedNow', { time: time(view.bookings.current.endsAt) }));
    } else if (view.bookings.next !== null) {
      parts.push(t('floor.describe.next', { time: time(view.bookings.next.startsAt) }));
    }
    return parts.join(', ');
  };

  const mapCopy: FloorMapCopy = {
    mapLabel: t('floor.mapLabel', { room: plan.name }),
    describe,
    caption: (view) =>
      view.bookings.current !== null
        ? t('floor.caption.reserved')
        : view.bookings.next !== null
          ? time(view.bookings.next.startsAt)
          : '',
  };

  const selected = views.find((view) => view.table.id === param(query['table'])) ?? null;

  /* --------------------------------------------------------- the seat form */

  const seatTables = views
    .filter((view) => isSeatable(view.table))
    .map((view) => ({
      value: view.table.id,
      label: t('floor.selectedTitle', { label: view.table.label }),
    }));
  const bookingChoices = seatableBookings(todays).map((booking) => ({
    value: partyValue('reservation', booking.id),
    label: t('floor.bookingChoice', {
      time: time(booking.startsAt),
      name: booking.guestName ?? t('floor.noName'),
      count: booking.partySize,
    }),
  }));
  const lineChoices = (line.ok ? seatableParties(line.data) : []).map((party) => ({
    value: partyValue('waitlist', party.id),
    label: t('floor.lineChoice', {
      position: party.position ?? '—',
      name: party.guestName ?? t('floor.noName'),
      count: party.partySize,
    }),
  }));

  /* --------------------------------------------------- setting tables aside */

  const bookable = assignableBookings(todays, now);
  const events = venue.ok ? assignableVenueBookings(venue.data.items, now) : [];
  const subjects = [
    ...bookable.map((booking) => ({
      value: `reservation:${booking.id}`,
      label: t('floor.bookingChoice', {
        time: time(booking.startsAt),
        name: booking.guestName ?? t('floor.noName'),
        count: booking.partySize,
      }),
    })),
    ...events.map((event) => ({
      value: `venue_booking:${event.id}`,
      label: t('floor.venueChoice', {
        time: time(event.slotStart),
        title: event.eventTitle ?? t('floor.untitledEvent'),
        count: event.partySize,
      }),
    })),
  ];
  const subjectName = new Map<string, string>([
    ...todays.map((booking): [string, string] => [
      booking.id,
      booking.guestName ?? t('floor.noName'),
    ]),
    ...events.map((event): [string, string] => [
      event.id,
      event.eventTitle ?? t('floor.untitledEvent'),
    ]),
  ]);
  const tableLabel = new Map(floor.tables.map((table) => [table.id, table.label]));
  const onThisPlan = new Set(views.map((view) => view.table.id));
  const planAssignments = assignments.filter((assignment) => onThisPlan.has(assignment.tableId));

  const assignCopy: AssignCopy = {
    subject: t('floor.subject'),
    noSubjects: t('floor.noSubjects'),
    scope: t('floor.scope'),
    scopeTables: t('floor.scopeTables'),
    scopeRoom: t('floor.scopeRoom'),
    tables: t('floor.tables'),
    assign: t('floor.assign'),
    assigned: t('floor.assigned'),
    release: t('floor.release'),
    released: t('floor.released'),
  };

  return (
    <>
      {header}

      {plans.length > 1 ? (
        <nav aria-label={t('floor.rooms')} className="flex flex-wrap gap-2 text-sm">
          {plans.map((room) => (
            <Link
              key={room.id}
              href={`${floorPath}?plan=${encodeURIComponent(room.id)}` as Route}
              aria-current={room.id === plan.id ? 'page' : undefined}
              className={
                room.id === plan.id
                  ? 'font-medium text-foreground underline underline-offset-2'
                  : 'text-link underline underline-offset-2'
              }
              data-testid="floor-room"
            >
              {room.name}
            </Link>
          ))}
        </nav>
      ) : null}

      <Panel
        title={t('floor.mapTitle', { room: plan.name })}
        description={
          <>
            {t('floor.mapHint')}{' '}
            <span data-testid="floor-legend">
              {t('floor.legend', {
                available: counts.available,
                seated: counts.seated,
                cleaning: counts.cleaning,
                blocked: counts.blocked,
              })}
            </span>
          </>
        }
      >
        {views.length === 0 ? (
          <EmptyNotice>{t('floor.noTables')}</EmptyNotice>
        ) : (
          <FloorMap
            plan={plan}
            views={views}
            selectedTableId={selected?.table.id ?? null}
            tableHref={tableHref}
            copy={mapCopy}
          />
        )}
      </Panel>

      <Panel
        title={
          selected === null
            ? t('floor.chooseTable')
            : t('floor.selectedTitle', { label: selected.table.label })
        }
      >
        {selected === null ? (
          <EmptyNotice>{t('floor.chooseTable')}</EmptyNotice>
        ) : (
          <div
            className="space-y-4"
            data-testid="floor-selected"
            data-status={selected.table.status}
          >
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <Badge tone={STATUS_TONE[selected.table.status]} data-testid="floor-selected-status">
                {statusLabel[selected.table.status]}
              </Badge>
              <span>
                {t('floor.selectedHint', {
                  min: selected.table.minCovers,
                  max: selected.table.maxCovers,
                })}
              </span>
              <span className="text-foreground-muted">
                {selected.section === null
                  ? t('floor.noSection')
                  : t('floor.section', { name: selected.section.name })}
              </span>
            </div>

            {selected.seating === null ? null : (
              <p className="text-sm" data-testid="floor-seating">
                {t('floor.seatedParty', {
                  kind: t(`floor.partyKinds.${selected.seating.partyKind}`),
                  count: selected.seating.partySize,
                  time: time(selected.seating.seatedAt),
                })}
                {selected.seating.expectedEndAt === null
                  ? null
                  : ` ${t('floor.expectedEnd', { time: time(selected.seating.expectedEndAt) })}`}
              </p>
            )}

            {selected.bookings.current !== null ? (
              <p className="text-sm" data-testid="floor-reserved-now">
                {t('floor.reservedNow', { time: time(selected.bookings.current.endsAt) })}
              </p>
            ) : selected.bookings.next !== null ? (
              <p className="text-sm text-foreground-muted" data-testid="floor-next-booking">
                {t('floor.nextBooking', { time: time(selected.bookings.next.startsAt) })}
              </p>
            ) : null}

            <TableControls
              businessId={businessId}
              table={selected.table}
              seating={selected.seating}
              offered={tableHostActionsFor(selected.table)}
              courses={floor.courseStatuses.map((key) => ({
                value: key,
                label: keyLabel(key, courseLabels),
              }))}
              csrfField={<CsrfField />}
              copy={{
                actions: {
                  block: t('floor.actions.block'),
                  unblock: t('floor.actions.unblock'),
                  mark_clean: t('floor.actions.mark_clean'),
                },
                clear: {
                  cleaning: t('floor.clear.cleaning'),
                  available: t('floor.clear.available'),
                },
                clearHint: t('floor.clearHint'),
                course: t('floor.course'),
                noCourse: t('floor.noCourse'),
                saveCourse: t('floor.saveCourse'),
                saved: t('floor.saved'),
              }}
            />

            {/*
              P97d: a note on this visit, which the guest's profile shows beside
              it. Written on the seating, so it is only offered while somebody
              is sitting here; the add-on decides on the write.
            */}
            {selected.seating === null ? null : (
              <VisitNoteForm
                key={selected.seating.id}
                businessId={businessId}
                seatingId={selected.seating.id}
                note={selected.seating.visitNote}
                noteMax={GUEST_NOTE_MAX}
                csrfField={<CsrfField />}
              />
            )}
          </div>
        )}
      </Panel>

      {/*
        TASK-331 · `RST-8`. Drawn where sections exist; a floor with none has
        nobody to rotate, and the set-up page is where that starts.
      */}
      {rotation.ok && rotation.data.sections.length > 0 ? (
        <Panel title={t('floor.rotation.title')} description={t('floor.rotation.subtitle')}>
          <RotationPanel
            businessId={businessId}
            rotation={rotation.data}
            csrfField={<CsrfField />}
            time={time}
            copy={{
              next: (name, section) => t('floor.rotation.next', { name, section }),
              nobody: t('floor.rotation.nobody'),
              unnamed: t('floor.rotation.unnamed'),
              noServer: t('floor.rotation.noServer'),
              off: t('floor.rotation.off'),
              now: (count) => t('floor.rotation.now', { count }),
              today: (count) => t('floor.rotation.today', { count }),
              lastSeated: (at) => t('floor.rotation.lastSeated', { time: at }),
              notSeated: t('floor.rotation.notSeated'),
              sendOff: (name) => t('floor.rotation.sendOff', { name }),
              bringBack: (name) => t('floor.rotation.bringBack', { name }),
              rule: t('floor.rotation.rule'),
              rules: {
                last_seated: t('floor.rotation.rules.last_seated'),
                current_covers: t('floor.rotation.rules.current_covers'),
                total_covers: t('floor.rotation.rules.total_covers'),
              },
              saveRule: t('floor.rotation.saveRule'),
              saved: t('floor.rotation.saved'),
              hint: t('floor.rotation.hint'),
            }}
          />
        </Panel>
      ) : null}

      <Panel title={t('floor.seatTitle')} description={t('floor.seatHint')}>
        {book.ok ? null : <ReadNotice reason={book.reason} />}
        {line.ok ? null : <ReadNotice reason={line.reason} />}
        <SeatPartyForm
          // A different chosen table is a different form: its default ticks change.
          key={selected?.table.id ?? 'none'}
          businessId={businessId}
          bookings={bookingChoices}
          line={lineChoices}
          tables={seatTables}
          preselected={selected !== null && isSeatable(selected.table) ? selected.table.id : null}
          csrfField={<CsrfField />}
          copy={{
            party: t('floor.party'),
            walkIn: t('floor.walkIn'),
            fromBook: t('floor.fromBook'),
            fromLine: t('floor.fromLine'),
            partySize: t('floor.partySize'),
            partySizeHint: t('floor.partySizeHint'),
            tables: t('floor.tables'),
            tablesHint: t('floor.tablesHint'),
            noTables: t('floor.noFreeTables'),
            seat: t('floor.seat'),
            seated: t('floor.seated'),
          }}
        />
      </Panel>

      <Panel title={t('floor.assignTitle')} description={t('floor.assignHint')}>
        {venue.ok ? null : <ReadNotice reason={venue.reason} />}
        <AssignForm
          businessId={businessId}
          planId={plan.id}
          subjects={subjects}
          tables={views.map((view) => ({
            value: view.table.id,
            label: t('floor.selectedTitle', { label: view.table.label }),
          }))}
          csrfField={<CsrfField />}
          copy={assignCopy}
        />
      </Panel>

      <Panel title={t('floor.assignmentsTitle')}>
        {!assigned.ok ? (
          <ReadNotice reason={assigned.reason} />
        ) : planAssignments.length === 0 ? (
          <EmptyNotice>{t('floor.assignmentsEmpty')}</EmptyNotice>
        ) : (
          <ul className="divide-y divide-border">
            {planAssignments.map((assignment) => (
              <li key={assignment.id}>
                <AssignmentRow
                  businessId={businessId}
                  assignment={assignment}
                  label={t('floor.assignmentRow', {
                    label: tableLabel.get(assignment.tableId) ?? '—',
                    start: time(assignment.startsAt),
                    end: time(assignment.endsAt),
                    subject: subjectName.get(assignment.subjectId) ?? t('floor.someBooking'),
                  })}
                  csrfField={<CsrfField />}
                  copy={assignCopy}
                />
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </>
  );
}

function param(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/** A namespace's labels for the keys a config row lists; a key with no copy reads its own name. */
function labels(
  t: { (key: string): string; has(key: string): boolean },
  namespace: string,
  keys: readonly string[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of keys) {
    if (t.has(`${namespace}.${key}`)) out[key] = t(`${namespace}.${key}`);
  }
  return out;
}
