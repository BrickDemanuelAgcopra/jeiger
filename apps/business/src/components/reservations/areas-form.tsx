'use client';

/**
 * The seating areas and their covers — the inventory (P81b · `RST-1`; feature
 * map §22 "seating areas", "capacity").
 *
 * ## An area left out is retired, never deleted
 *
 * The API's rule, and it matters on this screen: a booking still names where
 * it sat, and a restaurant that deletes "Terrace" in October must not thereby
 * erase where four hundred summer bookings were seated. So clearing a row's
 * name retires it — the API keeps the row with `active: false` — and a retired
 * area comes back by being typed in again.
 *
 * ## Covers are the thing the whole engine counts
 *
 * Availability is **peak occupancy** per area and for the room, so `covers` is
 * what decides whether a party fits at a time. It is not a table count: JEIGER
 * does not know which tables exist — floor plans are `RST-2`'s Guest Manager —
 * so the number here is people, and a seven-top and a two-top in the same room
 * are nine covers.
 *
 * The order the rows are typed in is the order guests are offered them, which
 * is why `sortOrder` is the row index rather than a field somebody fills in.
 */

import { type ReservationArea } from '@jeiger/contracts';
import { Checkbox, Input } from '@jeiger/ui';

import { saveAreas } from '@/actions/reservation.actions';
import { ActionForm, Submit } from '@/components/action-form';
import { MAX_AREA_ROWS } from '@/lib/reservation-form';

export interface AreasCopy {
  readonly name: string;
  readonly covers: string;
  readonly coversHint: string;
  readonly minParty: string;
  readonly maxParty: string;
  readonly maxPartyHint: string;
  readonly active: string;
  readonly area: string;
  readonly retiredHint: string;
  readonly save: string;
  readonly saved: string;
}

export function AreasForm({
  businessId,
  areas,
  csrfField,
  copy,
}: {
  readonly businessId: string;
  readonly areas: readonly ReservationArea[];
  readonly csrfField: React.ReactNode;
  readonly copy: AreasCopy;
}): React.JSX.Element {
  const rows: (ReservationArea | null)[] = [...areas];
  while (rows.length < MAX_AREA_ROWS) rows.push(null);

  return (
    <ActionForm
      action={saveAreas}
      csrfField={csrfField}
      hidden={{ businessId }}
      success={copy.saved}
      label={copy.save}
    >
      <p className="text-sm text-foreground-muted">{copy.retiredHint}</p>

      {rows.slice(0, MAX_AREA_ROWS).map((area, index) => (
        <div
          // The index is the identity — the grid is fixed-height so field names
          // stay put across a save.
          // eslint-disable-next-line react/no-array-index-key
          key={index}
          className="grid items-end gap-3 sm:grid-cols-5"
          data-testid={`area-row-${String(index)}`}
        >
          {area === null ? null : (
            <input type="hidden" name={`area-${String(index)}-id`} value={area.id} />
          )}
          <Input
            name={`area-${String(index)}-name`}
            defaultValue={area?.name ?? ''}
            label={`${copy.area} ${String(index + 1)}`}
            data-testid={`area-${String(index)}-name`}
          />
          <Input
            name={`area-${String(index)}-covers`}
            type="number"
            min={1}
            defaultValue={area === null ? '' : String(area.covers)}
            label={copy.covers}
            hint={copy.coversHint}
            data-testid={`area-${String(index)}-covers`}
          />
          <Input
            name={`area-${String(index)}-minParty`}
            type="number"
            min={1}
            defaultValue={area === null ? '' : String(area.minParty)}
            label={copy.minParty}
          />
          <Input
            name={`area-${String(index)}-maxParty`}
            type="number"
            min={1}
            defaultValue={
              area?.maxParty === undefined || area.maxParty === null ? '' : String(area.maxParty)
            }
            label={copy.maxParty}
            hint={copy.maxPartyHint}
          />
          <Checkbox
            name={`area-${String(index)}-active`}
            defaultChecked={area?.active ?? true}
            label={copy.active}
          />
        </div>
      ))}

      <Submit data-testid="areas-save">{copy.save}</Submit>
    </ActionForm>
  );
}
