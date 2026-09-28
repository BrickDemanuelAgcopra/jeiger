/**
 * The floor console's pure parts (P97c · `RST-2`; feature map §22 row 3 "Full
 * FOH console": tables, floor plans, assignment, statuses, course status,
 * server sections).
 *
 * Client-importable and `now`-injected, so the unit suite holds every rule
 * here without a browser or an API. Three kinds of thing live here.
 *
 * ## What a table offers is what the service would accept
 *
 * `tableHostActionsFor` is `TABLE_HOST_ACTIONS` filtered by the same
 * `tableHostActionAllowed` `SeatingService.tableAction` asks under its row
 * lock, and a table is offered to a party only where `canTransitionTable(…,
 * 'seated')` holds — the table half of `seatingFit`. A hand-written list would
 * agree today and drift on the next transition (the P81b rule), so the test
 * sweeps every status against the contracts tables.
 *
 * ## "Reserved" is derived for the instant the server drew
 *
 * A table's status is what is physically true of it (ADR-130 §1). Whether it
 * is set aside for a booking is `tableBookingsAt` over the
 * `GET …/floor/assignments` rows the page already read, for the server's
 * `now` — never the tablet's clock, and never a per-table request.
 *
 * ## The forms produce what the contracts schemas accept
 *
 * Each reader returns the schema's own refusal with its field path, so the
 * message lands on the box; the API re-checks everything (a table must fit its
 * plan, a section must exist) and answers with the same paths.
 */

import {
  CourseStatusKeySchema,
  FloorPlanWriteSchema,
  RestaurantTableWriteSchema,
  SeatRequestSchema,
  TABLE_HOST_ACTIONS,
  TABLE_SHAPES,
  TableAssignmentWriteSchema,
  TableClearTargetSchema,
  TableSectionWriteSchema,
  UPCOMING_RESERVATION_STATUSES,
  canTransitionReservation,
  canTransitionTable,
  canTransitionWaitlist,
  tableBookingsAt,
  tableHostActionAllowed,
  type BusinessReservation,
  type BusinessWaitlistParty,
  type VenueBooking,
  type FloorPlan,
  type FloorPlanWrite,
  type FloorState,
  type RestaurantTable,
  type RestaurantTableWrite,
  type SeatRequest,
  type TableAssignment,
  type TableAssignmentWrite,
  type TableBookingsAt,
  type TableClearTarget,
  type TableHostActionName,
  type TableSeating,
  type TableSection,
  type TableSectionWrite,
} from '@jeiger/contracts';

import { failure, fromZod, type ActionFailure } from '@/actions/action-result';
import type { FormParse } from '@/lib/reservation-form';

/* ---------------------------------------------------------------- the floor */

/** The floor plans a host can open, in the business's own order. */
export function activePlans(plans: readonly FloorPlan[]): readonly FloorPlan[] {
  return plans
    .filter((plan) => !plan.archived)
    .toSorted((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
}

/**
 * The plan a `?plan=` parameter names, else the first. A hand-edited or stale
 * id (an archived room) falls back rather than drawing an empty floor.
 */
export function planFromParam(
  plans: readonly FloorPlan[],
  value: string | undefined,
): FloorPlan | null {
  const open = activePlans(plans);
  return open.find((plan) => plan.id === value) ?? open[0] ?? null;
}

/** A plan's tables still in service. */
export function tablesOn(
  tables: readonly RestaurantTable[],
  planId: string,
): readonly RestaurantTable[] {
  return tables
    .filter((table) => table.floorPlanId === planId && !table.archived)
    .toSorted((a, b) => a.label.localeCompare(b.label, undefined, { numeric: true }));
}

/** The host's own acts on a table — exactly those `tableAction` accepts from its status. */
export function tableHostActionsFor(table: Pick<RestaurantTable, 'status'>): TableHostActionName[] {
  return TABLE_HOST_ACTIONS.filter((action) => tableHostActionAllowed(table.status, action));
}

/** May a party sit here now? The per-table half of `seatingFit`. */
export function isSeatable(table: Pick<RestaurantTable, 'status' | 'archived'>): boolean {
  return !table.archived && canTransitionTable(table.status, 'seated');
}

/** The open seating at a table, when it is seated. */
export function seatingAt(
  table: Pick<RestaurantTable, 'seatingId'>,
  seatings: readonly TableSeating[],
): TableSeating | null {
  if (table.seatingId === null) return null;
  return (
    seatings.find((seating) => seating.id === table.seatingId && seating.clearedAt === null) ?? null
  );
}

/** One table as the console draws it at the server's instant. */
export interface FloorTableView {
  readonly table: RestaurantTable;
  readonly section: TableSection | null;
  readonly seating: TableSeating | null;
  readonly bookings: TableBookingsAt<TableAssignment>;
}

export function floorTableViews(
  state: Pick<FloorState, 'tables' | 'sections' | 'seatings'>,
  planId: string,
  assignments: readonly TableAssignment[],
  now: Date,
): readonly FloorTableView[] {
  return tablesOn(state.tables, planId).map((table) => ({
    table,
    section: state.sections.find((section) => section.id === table.sectionId) ?? null,
    seating: seatingAt(table, state.seatings),
    bookings: tableBookingsAt(table.id, assignments, now),
  }));
}

/**
 * How many tables are in each status on one plan, every status present — a
 * legend that drops a zero reads as "this status does not exist here".
 */
export function statusCounts(
  tables: readonly Pick<RestaurantTable, 'status'>[],
): Readonly<Record<RestaurantTable['status'], number>> {
  const counts = { available: 0, seated: 0, cleaning: 0, blocked: 0 };
  for (const table of tables) counts[table.status] += 1;
  return counts;
}

/* -------------------------------------------------------- who can be seated */

/**
 * Today's bookings a host may seat: the booking's own transition to `seated`
 * must be legal, because seating one moves the reservation in the same
 * transaction (ADR-130 §3) and `ReservationService` refuses the rest.
 */
export function seatableBookings<T extends Pick<BusinessReservation, 'status'>>(
  bookings: readonly T[],
): readonly T[] {
  return bookings.filter((booking) => canTransitionReservation(booking.status, 'seated'));
}

/** The line's parties a host may seat — the line's own transition, as above. */
export function seatableParties<T extends Pick<BusinessWaitlistParty, 'status'>>(
  parties: readonly T[],
): readonly T[] {
  return parties.filter((party) => canTransitionWaitlist(party.status, 'seated'));
}

/**
 * Bookings tables may be set aside for: a reservation still ahead of its
 * guest (`UPCOMING_RESERVATION_STATUSES`, the statuses the API reads a slot
 * for, minus a hold somebody is still filling in and a table already seated)
 * whose slot has not ended.
 */
export function assignableBookings<T extends Pick<BusinessReservation, 'status' | 'endsAt'>>(
  bookings: readonly T[],
  now: Date,
): readonly T[] {
  return bookings.filter(
    (booking) =>
      (UPCOMING_RESERVATION_STATUSES as readonly string[]).includes(booking.status) &&
      Date.parse(booking.endsAt) > now.getTime(),
  );
}

/** An accepted venue booking (an event held here) whose slot has not ended. */
export function assignableVenueBookings<T extends Pick<VenueBooking, 'status' | 'slotEnd'>>(
  bookings: readonly T[],
  now: Date,
): readonly T[] {
  return bookings.filter(
    (booking) => booking.status === 'accepted' && Date.parse(booking.slotEnd) > now.getTime(),
  );
}

/* ---------------------------------------------------------------- the labels */

/**
 * A catalogue key's label: the app's own words where it has them, else the
 * key made readable. Course statuses and kiosk requests are **config rows**
 * (q866, q870), so an operator can add a key this app has never heard of; it
 * is drawn as `Window seat` rather than as `window_seat` or not at all.
 */
export function keyLabel(key: string, labels: Readonly<Record<string, string>>): string {
  const known = labels[key];
  if (known !== undefined && known.length > 0) return known;
  const words = key.replaceAll('_', ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/* ---------------------------------------------------------------- the forms */

function text(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

/** A whole number, `null` for an empty box, `undefined` for text that is not one. */
function integer(form: FormData, name: string): number | null | undefined {
  const raw = text(form, name);
  if (raw.length === 0) return null;
  if (!/^\d+$/u.test(raw)) return undefined;
  return Number.parseInt(raw, 10);
}

function notANumber<T>(path: string): FormParse<T> {
  return {
    ok: false,
    failure: failure('A whole number, please.', {
      fieldErrors: [{ path, code: 'invalid', message: 'A whole number.' }],
      code: 'validation_failed',
    }),
  };
}

/** Read named whole-number boxes; the first that is not a number is refused by name. */
function integers<K extends string>(
  form: FormData,
  names: readonly K[],
):
  | { readonly ok: true; readonly values: Record<K, number | null> }
  | { readonly ok: false; readonly path: K } {
  const values = {} as Record<K, number | null>;
  for (const name of names) {
    const value = integer(form, name);
    if (value === undefined) return { ok: false, path: name };
    values[name] = value;
  }
  return { ok: true, values };
}

/** An optional id from a `<select>` whose empty option means "none". */
function optionalId(form: FormData, name: string): string | null {
  const raw = text(form, name);
  return raw.length === 0 ? null : raw;
}

export function parsePlanForm(form: FormData): FormParse<FloorPlanWrite> {
  const read = integers(form, ['width', 'height', 'sortOrder'] as const);
  if (!read.ok) return notANumber(read.path);
  const parsed = FloorPlanWriteSchema.safeParse({
    name: text(form, 'name'),
    width: read.values.width,
    height: read.values.height,
    ...(read.values.sortOrder === null ? {} : { sortOrder: read.values.sortOrder }),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'That floor plan could not be saved.') };
}

export function parseSectionForm(form: FormData): FormParse<TableSectionWrite> {
  const parsed = TableSectionWriteSchema.safeParse({
    name: text(form, 'name'),
    colour: text(form, 'colour'),
    staffUserId: optionalId(form, 'staffUserId'),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'That section could not be saved.') };
}

export function parseTableForm(form: FormData): FormParse<RestaurantTableWrite> {
  const read = integers(form, [
    'minCovers',
    'maxCovers',
    'x',
    'y',
    'width',
    'height',
    'rotation',
  ] as const);
  if (!read.ok) return notANumber(read.path);
  const { minCovers, rotation, ...required } = read.values;
  const parsed = RestaurantTableWriteSchema.safeParse({
    floorPlanId: text(form, 'floorPlanId'),
    label: text(form, 'label'),
    shape: text(form, 'shape'),
    ...required,
    // An empty box is the schema's default, never a zero: a table for "no one"
    // is refused, and an unrotated table is 0 anyway.
    ...(minCovers === null ? {} : { minCovers }),
    ...(rotation === null ? {} : { rotation }),
    areaId: optionalId(form, 'areaId'),
    sectionId: optionalId(form, 'sectionId'),
  });
  return parsed.success
    ? { ok: true, data: parsed.data }
    : { ok: false, failure: fromZod(parsed.error, 'That table could not be saved.') };
}

/** The shapes a table may be drawn as, for the form's `<select>`. */
export const TABLE_SHAPE_OPTIONS = TABLE_SHAPES;

/**
 * The party a seating is for, as one `<select>` value: `reservation:<id>`,
 * `waitlist:<id>` or `walk_in` (whose size is its own box). One control
 * rather than three, because a host seats one party at a time and three
 * half-filled pickers would be a form that can say two things at once.
 */
export const WALK_IN = 'walk_in';

export function partyValue(kind: 'reservation' | 'waitlist', id: string): string {
  return `${kind}:${id}`;
}

export function parseSeatForm(form: FormData): FormParse<SeatRequest> {
  const tableIds = form
    .getAll('tableId')
    .filter((value): value is string => typeof value === 'string');
  const party = text(form, 'party');
  let body: unknown;
  if (party === WALK_IN) {
    const partySize = integer(form, 'partySize');
    if (partySize === undefined) return notANumber('partySize');
    if (partySize === null) {
      return {
        ok: false,
        failure: failure('How many people are in the party?', {
          fieldErrors: [{ path: 'partySize', code: 'required', message: 'Required.' }],
          code: 'validation_failed',
        }),
      };
    }
    body = { tableIds, party: { kind: 'walk_in', partySize } };
  } else {
    const [kind, id = ''] = party.split(':');
    body =
      kind === 'reservation'
        ? { tableIds, party: { kind, reservationId: id } }
        : kind === 'waitlist'
          ? { tableIds, party: { kind, partyId: id } }
          : { tableIds, party: {} };
  }
  const parsed = SeatRequestSchema.safeParse(body);
  if (parsed.success) return { ok: true, data: parsed.data };
  // The schema speaks of `tableIds` and `party.*`; the form's boxes are `tableId` and `party`.
  return {
    ok: false,
    failure: onBoxes(fromZod(parsed.error, 'That party could not be seated.'), [
      ['tableIds', 'tableId'],
      ['party.partySize', 'partySize'],
      ['party', 'party'],
    ]),
  };
}

/**
 * A schema's refusal moved onto the boxes the form draws: the first rule whose
 * schema path prefixes an error's path renames it; anything else keeps its own.
 */
function onBoxes(
  refused: ActionFailure,
  rules: readonly (readonly [schemaPath: string, box: string])[],
): ActionFailure {
  const box = (path: string): string =>
    rules.find(([schemaPath]) => path.startsWith(schemaPath))?.[1] ?? path;
  return failure(refused.message, {
    fieldErrors: refused.fieldErrors.map((error) => ({
      path: box(error.path),
      code: error.code,
      message: error.message,
    })),
    ...(refused.code === undefined ? {} : { code: refused.code }),
  });
}

export function parseClearForm(form: FormData): FormParse<{ nextStatus: TableClearTarget }> {
  const parsed = TableClearTargetSchema.safeParse(text(form, 'nextStatus'));
  return parsed.success
    ? { ok: true, data: { nextStatus: parsed.data } }
    : { ok: false, failure: fromZod(parsed.error, 'Choose where the tables go.') };
}

export function parseCourseForm(form: FormData): FormParse<{ courseStatus: string | null }> {
  const raw = text(form, 'courseStatus');
  if (raw.length === 0) return { ok: true, data: { courseStatus: null } };
  const parsed = CourseStatusKeySchema.safeParse(raw);
  return parsed.success
    ? { ok: true, data: { courseStatus: parsed.data } }
    : { ok: false, failure: fromZod(parsed.error, 'That course is not one this floor uses.') };
}

/**
 * Setting tables aside: a booking (`reservation:<id>` or `venue_booking:<id>`)
 * and either the ticked tables or the whole room (`scope=room` with the plan
 * the form is on). The schema refuses both-or-neither; the form offers one.
 */
export function parseAssignForm(form: FormData): FormParse<TableAssignmentWrite> {
  const [subjectType = '', subjectId = ''] = text(form, 'subject').split(':');
  const room = text(form, 'scope') === 'room';
  const tableIds = form
    .getAll('tableId')
    .filter((value): value is string => typeof value === 'string');
  const parsed = TableAssignmentWriteSchema.safeParse({
    subjectType,
    subjectId,
    ...(room ? { floorPlanId: text(form, 'floorPlanId') } : { tableIds }),
  });
  if (parsed.success) return { ok: true, data: parsed.data };
  return {
    ok: false,
    failure: onBoxes(fromZod(parsed.error, 'Those tables could not be set aside.'), [
      ['tableIds', 'tableId'],
      ['subject', 'subject'],
    ]),
  };
}
