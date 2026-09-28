'use client';

/**
 * The acts on the floor (P97c · `RST-2`; feature map §22 row 3: assignment,
 * statuses, course status, party management).
 *
 * ## Each control is drawn only where the service would accept it
 *
 * A table offers block / unblock / mark clean from `tableHostActionsFor` (the
 * contracts table `SeatingService.tableAction` asks), a seated table offers
 * its seating's clear and course, and the seat form lists only tables that
 * may take a party now (`isSeatable`). The page decided all of that on the
 * server for the server's `now`; this file only draws it.
 *
 * ## Working the floor is never gated, setting tables aside is
 *
 * Seating, clearing, a course and a table's own acts carry no add-on on the
 * API, and neither does releasing a table from a booking. Setting tables
 * aside does (`@Requires('guest_manager')`), and the refusal is the API's own
 * sentence under the form — the forms are drawn unconditionally (P81b).
 */

import { useState } from 'react';
import type {
  RestaurantTable,
  TableAssignment,
  TableClearTarget,
  TableHostActionName,
  TableSeating,
} from '@jeiger/contracts';
import { Checkbox, Input, RadioGroup, Select } from '@jeiger/ui';

import {
  assignTables,
  blockTable,
  clearSeating,
  markTableClean,
  releaseAssignment,
  seatParty,
  setCourse,
  unblockTable,
} from '@/actions/floor.actions';
import { ActionForm, Submit, type ConsoleAction } from '@/components/action-form';
import { WALK_IN } from '@/lib/floor';

const TABLE_ACTIONS: Readonly<Record<TableHostActionName, ConsoleAction<RestaurantTable>>> = {
  block: blockTable,
  unblock: unblockTable,
  mark_clean: markTableClean,
};

export interface TableControlsCopy {
  readonly actions: Readonly<Record<TableHostActionName, string>>;
  readonly clear: Readonly<Record<TableClearTarget, string>>;
  readonly clearHint: string;
  readonly course: string;
  readonly noCourse: string;
  readonly saveCourse: string;
  readonly saved: string;
}

/** What the host may do to the table they chose, and to the party sitting there. */
export function TableControls({
  businessId,
  table,
  seating,
  offered,
  courses,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly table: RestaurantTable;
  readonly seating: TableSeating | null;
  /** `tableHostActionsFor(table)`, decided by the page. */
  readonly offered: readonly TableHostActionName[];
  /** `{ value, label }` for each course the floor uses, in order. */
  readonly courses: readonly { readonly value: string; readonly label: string }[];
  readonly csrfField: React.ReactNode;
  readonly copy: TableControlsCopy;
}): React.JSX.Element {
  return (
    <div className="space-y-4">
      {seating === null ? null : (
        <>
          {courses.length === 0 ? null : (
            <ActionForm
              action={setCourse}
              csrfField={csrfField}
              hidden={{ businessId, seatingId: seating.id }}
              success={copy.saved}
              label={copy.course}
            >
              <div className="flex flex-wrap items-end gap-3">
                <Select
                  name="courseStatus"
                  label={copy.course}
                  defaultValue={seating.courseStatus ?? ''}
                  options={[{ value: '', label: copy.noCourse }, ...courses]}
                  containerClassName="max-w-56"
                  data-testid="floor-course"
                />
                <Submit variant="secondary" data-testid="floor-course-save">
                  {copy.saveCourse}
                </Submit>
              </div>
            </ActionForm>
          )}

          <div className="space-y-2">
            <p className="text-sm text-foreground-muted">{copy.clearHint}</p>
            <div className="flex flex-wrap gap-2">
              {(['cleaning', 'available'] as const).map((nextStatus) => (
                <ActionForm
                  key={nextStatus}
                  action={clearSeating}
                  csrfField={csrfField}
                  hidden={{ businessId, seatingId: seating.id, nextStatus }}
                  className="contents"
                  label={copy.clear[nextStatus]}
                >
                  <Submit
                    variant={nextStatus === 'cleaning' ? 'primary' : 'secondary'}
                    data-testid={`floor-clear-${nextStatus}`}
                  >
                    {copy.clear[nextStatus]}
                  </Submit>
                </ActionForm>
              ))}
            </div>
          </div>
        </>
      )}

      {offered.length === 0 ? null : (
        <div className="flex flex-wrap gap-2">
          {offered.map((action) => (
            <ActionForm
              key={action}
              action={TABLE_ACTIONS[action]}
              csrfField={csrfField}
              hidden={{ businessId, tableId: table.id }}
              className="contents"
              label={copy.actions[action]}
            >
              <Submit
                size="sm"
                variant={action === 'mark_clean' ? 'primary' : 'secondary'}
                data-testid={`floor-action-${action}`}
              >
                {copy.actions[action]}
              </Submit>
            </ActionForm>
          ))}
        </div>
      )}
    </div>
  );
}

export interface SeatPartyCopy {
  readonly party: string;
  readonly walkIn: string;
  readonly fromBook: string;
  readonly fromLine: string;
  readonly partySize: string;
  readonly partySizeHint: string;
  readonly tables: string;
  readonly tablesHint: string;
  readonly noTables: string;
  readonly seat: string;
  readonly seated: string;
}

export interface Choice {
  readonly value: string;
  readonly label: string;
}

/**
 * Seat one party at one or more tables. The party is one `<select>`: a
 * booking from today's book, a party from the line, or a walk-in whose size
 * is its own box (`parseSeatForm`). The tables are those that may take a
 * party now; ticking several combines them for a large party.
 */
export function SeatPartyForm({
  businessId,
  bookings,
  line,
  tables,
  preselected,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly bookings: readonly Choice[];
  readonly line: readonly Choice[];
  readonly tables: readonly Choice[];
  readonly preselected: string | null;
  readonly csrfField: React.ReactNode;
  readonly copy: SeatPartyCopy;
}): React.JSX.Element {
  const [party, setParty] = useState<string>(WALK_IN);

  if (tables.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="floor-seat-none">
        {copy.noTables}
      </p>
    );
  }

  return (
    <ActionForm
      action={seatParty}
      csrfField={csrfField}
      hidden={{ businessId }}
      success={copy.seated}
      label={copy.seat}
    >
      <div className="grid items-end gap-3 sm:grid-cols-2">
        <Select
          name="party"
          label={copy.party}
          value={party}
          onChange={setParty}
          options={[
            { value: WALK_IN, label: copy.walkIn },
            ...bookings.map((choice) => ({
              ...choice,
              label: `${copy.fromBook}: ${choice.label}`,
            })),
            ...line.map((choice) => ({ ...choice, label: `${copy.fromLine}: ${choice.label}` })),
          ]}
          data-testid="floor-seat-party"
        />
        {party === WALK_IN ? (
          <Input
            name="partySize"
            type="number"
            min={1}
            label={copy.partySize}
            hint={copy.partySizeHint}
            data-testid="floor-seat-size"
          />
        ) : null}
      </div>

      <fieldset className="space-y-2">
        <legend className="type-caption text-foreground-muted">{copy.tables}</legend>
        <p className="type-caption text-foreground-subtle">{copy.tablesHint}</p>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {tables.map((table) => (
            <Checkbox
              key={table.value}
              name="tableId"
              value={table.value}
              label={table.label}
              defaultChecked={table.value === preselected}
              data-testid="floor-seat-table"
            />
          ))}
        </div>
      </fieldset>

      <Submit data-testid="floor-seat">{copy.seat}</Submit>
    </ActionForm>
  );
}

export interface AssignCopy {
  readonly subject: string;
  readonly noSubjects: string;
  readonly scope: string;
  readonly scopeTables: string;
  readonly scopeRoom: string;
  readonly tables: string;
  readonly assign: string;
  readonly assigned: string;
  readonly release: string;
  readonly released: string;
}

/** Set tables, or this whole room, aside for a booking that still stands. */
export function AssignForm({
  businessId,
  planId,
  subjects,
  tables,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly planId: string;
  readonly subjects: readonly Choice[];
  /** Every table on the plan in service — a blocked one may be back by then. */
  readonly tables: readonly Choice[];
  readonly csrfField: React.ReactNode;
  readonly copy: AssignCopy;
}): React.JSX.Element {
  const [scope, setScope] = useState<'tables' | 'room'>('tables');

  if (subjects.length === 0) {
    return (
      <p className="text-sm text-foreground-muted" data-testid="floor-assign-none">
        {copy.noSubjects}
      </p>
    );
  }

  return (
    <ActionForm
      action={assignTables}
      csrfField={csrfField}
      hidden={{ businessId, floorPlanId: planId, scope }}
      success={copy.assigned}
      label={copy.assign}
    >
      <Select
        name="subject"
        label={copy.subject}
        options={subjects}
        containerClassName="max-w-md"
        data-testid="floor-assign-subject"
      />
      {/* No `name`: the choice travels as the hidden `scope`, which `parseAssignForm` reads. */}
      <RadioGroup
        aria-label={copy.scope}
        layout="row"
        value={scope}
        onValueChange={(value) => setScope(value === 'room' ? 'room' : 'tables')}
        options={[
          { value: 'tables', label: copy.scopeTables },
          { value: 'room', label: copy.scopeRoom },
        ]}
        data-testid="floor-assign-scope"
      />
      {scope === 'tables' ? (
        <fieldset className="space-y-2">
          <legend className="type-caption text-foreground-muted">{copy.tables}</legend>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {tables.map((table) => (
              <Checkbox
                key={table.value}
                name="tableId"
                value={table.value}
                label={table.label}
                data-testid="floor-assign-table"
              />
            ))}
          </div>
        </fieldset>
      ) : null}
      <Submit data-testid="floor-assign">{copy.assign}</Submit>
    </ActionForm>
  );
}

/** One table set aside, with the release that is never gated. */
export function AssignmentRow({
  businessId,
  assignment,
  label,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly assignment: TableAssignment;
  /** "Table 4 · 20:00–21:30 · Ada Lovelace, 4", worded by the page. */
  readonly label: string;
  readonly csrfField: React.ReactNode;
  readonly copy: AssignCopy;
}): React.JSX.Element {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2 py-2"
      data-testid="floor-assignment"
      data-assignment-id={assignment.id}
    >
      <p className="text-sm">{label}</p>
      <ActionForm
        action={releaseAssignment}
        csrfField={csrfField}
        hidden={{ businessId, assignmentId: assignment.id }}
        success={copy.released}
        className="contents"
        label={copy.release}
      >
        <Submit size="sm" variant="secondary" data-testid="floor-release">
          {copy.release}
        </Submit>
      </ActionForm>
    </div>
  );
}
