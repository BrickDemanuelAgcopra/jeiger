'use client';

/**
 * Placing a map pin (`BIZ-2`, feature map §8's "map pin").
 *
 * ## Two controls for one value, and both are real
 *
 * Clicking the map places the pin; the two number fields hold the same value
 * and can be typed into. That is not a convenience — it is the accessible path.
 * A map click is a pointer gesture with a *specific target*, which no keyboard
 * or switch user can perform, and WCAG 2.1.1 has no exception for maps. The
 * numeric fields are the equivalent, and they are visible rather than hidden
 * behind an "advanced" disclosure, because a hidden alternative is one nobody
 * finds.
 *
 * They are also the better control for the common case: a business owner
 * usually knows their address, and the coordinates come from a geocoder — which
 * `GEO-2` provides and `geo.geocoder_provider` ships as `none`, so this form
 * cannot call one and says so.
 *
 * ## The map has no imagery, and that is stated
 *
 * `lib/map-projection.ts` carries the argument. Finding a street corner on a
 * graticule is genuinely hard, and pretending otherwise would be worse than
 * admitting it: the hint tells somebody to type the numbers if they have them.
 */

import { useId } from 'react';
import { Input } from '@jeiger/ui';

import { SearchMap } from '@/components/search/search-map';
import type { Coordinates } from '@/lib/map-projection';

export interface PinPickerProps {
  readonly value: Coordinates | null;
  readonly onChange: (value: Coordinates | null) => void;
  readonly label: string;
  readonly hint: string;
  readonly latitudeLabel: string;
  readonly longitudeLabel: string;
  readonly error?: string | undefined;
}

export function PinPicker({
  value,
  onChange,
  label,
  hint,
  latitudeLabel,
  longitudeLabel,
  error,
}: PinPickerProps): React.JSX.Element {
  const groupId = useId();

  return (
    <fieldset className="flex flex-col gap-3" aria-describedby={`${groupId}-hint`}>
      <legend className="text-sm font-medium">{label}</legend>
      <p id={`${groupId}-hint`} className="text-sm text-foreground-muted">
        {hint}
      </p>

      {/*
        The map is a *secondary* way in, and the tap is `SearchMap`'s own
        `onPick` rather than a click handler wrapped around it — a click handler
        on a non-interactive element is a pointer-only affordance with no
        keyboard equivalent, and the equivalent here is the two fields below.
      */}
      <SearchMap
        pins={
          value === null ? [] : [{ id: 'pin', name: label, coordinates: value, sponsored: false }]
        }
        onPick={onChange}
        // A pin picker does not search: the button would offer to re-query a
        // result list this form does not have.
        onSearchArea={() => undefined}
      />

      <div className="flex gap-3">
        <Input
          label={latitudeLabel}
          name="latitude"
          type="number"
          step="any"
          min={-90}
          max={90}
          required
          value={value === null ? '' : String(value.latitude)}
          onChange={(event) =>
            onChange({
              latitude: Number(event.currentTarget.value),
              longitude: value?.longitude ?? 0,
            })
          }
          {...(error === undefined ? {} : { error })}
        />
        <Input
          label={longitudeLabel}
          name="longitude"
          type="number"
          step="any"
          min={-180}
          max={180}
          required
          value={value === null ? '' : String(value.longitude)}
          onChange={(event) =>
            onChange({
              latitude: value?.latitude ?? 0,
              longitude: Number(event.currentTarget.value),
            })
          }
        />
      </div>
    </fieldset>
  );
}
