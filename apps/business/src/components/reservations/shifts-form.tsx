'use client';

/**
 * The shifts a seating may **start** in (P81b · `RST-1`; feature map §22
 * "Shifts").
 *
 * ## Saved whole, and a row left out is deleted
 *
 * `PUT …/shifts` replaces the list. So the grid renders a fixed number of rows
 * — the field names are then stable across a save, and a row a restaurant
 * clears the name of is one it deleted. A grid that grew and shrank would
 * renumber the rows under somebody mid-edit, and the row they were typing in
 * would become a different row.
 *
 * ## The weekly grid is the listing's own
 *
 * `parseWeeklyHours` with a per-shift prefix, so "the Tuesday evening row"
 * names *which* shift's Tuesday. It is the same parser the Hours screen uses,
 * because a second implementation is a second set of DST and overnight bugs —
 * and a shift really can be overnight, which is why `24:00` is a value the
 * engine reads and `00:00` means something else.
 *
 * One interval per day here rather than the Hours screen's six: a shift is
 * "dinner", and a restaurant with two dinner windows on a Tuesday has two
 * shifts. The engine lays starts from every shift's windows and unions them.
 */

import { type ReservationShift } from '@jeiger/contracts';
import { Checkbox, Input } from '@jeiger/ui';

import { saveShifts } from '@/actions/reservation.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { WEEKDAYS, rowsForDay, type Weekday, type WeeklyHoursForm } from '@/lib/hours-form';
import { MAX_SHIFT_ROWS, shiftFieldPrefix } from '@/lib/reservation-form';

export interface ShiftsCopy {
  readonly name: string;
  readonly intervalMinutes: string;
  readonly intervalHint: string;
  readonly maxParty: string;
  readonly maxPartyHint: string;
  readonly active: string;
  readonly opens: string;
  readonly closes: string;
  readonly days: Readonly<Record<Weekday, string>>;
  readonly shift: string;
  readonly overnightHint: string;
  readonly save: string;
  readonly saved: string;
}

export function ShiftsForm({
  businessId,
  shifts,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly shifts: readonly ReservationShift[];
  readonly csrfField: React.ReactNode;
  readonly copy: ShiftsCopy;
}): React.JSX.Element {
  const rows: (ReservationShift | null)[] = [...shifts];
  while (rows.length < MAX_SHIFT_ROWS) rows.push(null);

  return (
    <ActionForm
      action={saveShifts}
      csrfField={csrfField}
      hidden={{ businessId }}
      success={copy.saved}
      label={copy.save}
    >
      <p className="text-sm text-foreground-muted">{copy.overnightHint}</p>

      {rows.slice(0, MAX_SHIFT_ROWS).map((shift, index) => (
        <fieldset
          // The field names are the index (see the header); the React key is the
          // shift a row holds, so a row that comes to hold a different shift — a
          // copy landing in an empty row (P97d), a first save — remounts with that
          // shift's own defaults. Otherwise an uncontrolled "Active" box would stay
          // ticked over an inactive copy and the next save would switch it on.
          key={shift?.id ?? `empty-${String(index)}`}
          className="space-y-3 rounded-md border border-border p-4"
          data-testid={`shift-row-${String(index)}`}
        >
          <legend className="px-1 text-sm text-foreground-muted">
            {copy.shift} {index + 1}
          </legend>

          {shift === null ? null : (
            <input type="hidden" name={`shift-${String(index)}-id`} value={shift.id} />
          )}

          <div className="grid gap-3 sm:grid-cols-3">
            <Input
              name={`shift-${String(index)}-name`}
              defaultValue={shift?.name ?? ''}
              label={copy.name}
              data-testid={`shift-${String(index)}-name`}
            />
            <Input
              name={`shift-${String(index)}-intervalMinutes`}
              type="number"
              min={5}
              step={5}
              defaultValue={
                shift?.intervalMinutes === undefined || shift.intervalMinutes === null
                  ? ''
                  : String(shift.intervalMinutes)
              }
              label={copy.intervalMinutes}
              hint={copy.intervalHint}
            />
            <Input
              name={`shift-${String(index)}-maxParty`}
              type="number"
              min={1}
              defaultValue={
                shift?.maxParty === undefined || shift.maxParty === null
                  ? ''
                  : String(shift.maxParty)
              }
              label={copy.maxParty}
              hint={copy.maxPartyHint}
            />
          </div>

          <Checkbox
            name={`shift-${String(index)}-active`}
            defaultChecked={shift?.active ?? true}
            label={copy.active}
          />

          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {WEEKDAYS.map((day) => {
              const [interval] = rowsForDay(shift?.windows as WeeklyHoursForm | undefined, day, 1);
              return (
                <div key={day} className="space-y-1">
                  <p className="text-sm font-medium">{copy.days[day]}</p>
                  <Input
                    name={`${shiftFieldPrefix(index)}day-${day}-opens-0`}
                    defaultValue={interval?.opens ?? ''}
                    placeholder="18:00"
                    label={copy.opens}
                    mono
                  />
                  <Input
                    name={`${shiftFieldPrefix(index)}day-${day}-closes-0`}
                    defaultValue={interval?.closes ?? ''}
                    placeholder="22:00"
                    label={copy.closes}
                    mono
                  />
                </div>
              );
            })}
          </div>
        </fieldset>
      ))}

      <Submit data-testid="shifts-save">{copy.save}</Submit>
    </ActionForm>
  );
}
