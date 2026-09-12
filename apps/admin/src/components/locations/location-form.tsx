'use client';

/**
 * The one location editor, used to add and to edit (`GEO-1`).
 *
 * Add and edit post the same fifteen fields because `PUT /admin/locations/:id`
 * is a **replace** — its own summary says a partial update of one dimension is
 * how a hierarchy comes to mean something nobody intended — so a second,
 * smaller "edit" form would be the thing that silently clears a city's
 * timezone. One component, two actions.
 *
 * ## The parent picker offers one kind, and that is the hierarchy rule
 *
 * `canParentLocation` in `@jeiger/contracts` says a city hangs from a state or
 * a country and a neighborhood from a city. The API enforces it; this offers
 * only rows of the kind immediately above, so the refusal is one an operator
 * cannot reach rather than one they have to read. A country's picker is absent
 * entirely, because a country has no parent — which is a schema refinement, not
 * a convention.
 *
 * ## `supported` is the switch that matters and it says so
 *
 * Unchecking it is how JEIGER stops operating somewhere without losing the row:
 * an address there still geocodes, a report still says where it came from, and
 * discovery excludes it. That is the alternative to deleting, and the delete
 * button next door says the same thing — a destructive control whose better
 * alternative is one field away needs the alternative named beside it.
 */

import { useActionState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import type { LocationKind } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  createLocationAction,
  updateLocationAction,
  type LocationWriteResult,
} from '@/actions/locations.actions';
import { FormMessage } from '@/components/form-message';
import type { AdminLocation } from '@/lib/server/locations';

export function LocationForm({
  kind,
  location,
  parents,
  csrfField,
}: {
  /** The kind this screen manages. Fixed: the screen *is* the kind. */
  readonly kind: LocationKind;
  /** The row being edited, or `undefined` to add one. */
  readonly location?: AdminLocation;
  /** Rows of the kind immediately above, for the parent picker. */
  readonly parents: readonly AdminLocation[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const editing = location !== undefined;

  const [state, action, pending] = useActionState<
    ActionResult<LocationWriteResult> | undefined,
    FormData
  >(editing ? updateLocationAction : createLocationAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="kind" value={kind} />
      {editing ? <input type="hidden" name="id" value={location.id} /> : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Input
          name="name"
          label="Name"
          required
          defaultValue={location?.name ?? ''}
          error={fieldError(state, 'name')}
        />
        <Input
          name="slug"
          label="Slug"
          required
          mono
          defaultValue={location?.slug ?? ''}
          hint="Unique under the same parent."
          error={fieldError(state, 'slug')}
        />
        <Input
          name="code"
          label="Code"
          mono
          defaultValue={location?.code ?? ''}
          hint={codeHint(kind)}
          error={fieldError(state, 'code')}
        />

        {kind === 'country' ? null : (
          <Select
            name="parentId"
            label="Parent"
            defaultValue={location?.parentId ?? ''}
            options={[
              { value: '', label: '— none —' },
              ...parents.map((parent) => ({ value: parent.id, label: parent.name })),
            ]}
            hint={`A ${kind} hangs from the tier above it.`}
          />
        )}

        <Input
          name="timezone"
          label="Timezone"
          mono
          defaultValue={location?.timezone ?? ''}
          hint="IANA, e.g. Europe/London."
          error={fieldError(state, 'timezone')}
        />
        <Input
          name="currency"
          label="Currency"
          mono
          defaultValue={location?.currency ?? ''}
          hint="ISO-4217, e.g. GBP."
          error={fieldError(state, 'currency')}
        />
        <Input
          name="language"
          label="Language"
          mono
          defaultValue={location?.language ?? ''}
          hint="BCP-47, e.g. en-GB."
          error={fieldError(state, 'language')}
        />
        <Input
          name="latitude"
          label="Centroid latitude"
          mono
          defaultValue={location?.centroid?.latitude ?? ''}
          error={fieldError(state, 'centroid.latitude')}
        />
        <Input
          name="longitude"
          label="Centroid longitude"
          mono
          defaultValue={location?.centroid?.longitude ?? ''}
          error={fieldError(state, 'centroid.longitude')}
        />
        <Input
          name="population"
          label="Population"
          type="number"
          min={0}
          mono
          defaultValue={location?.population ?? ''}
          error={fieldError(state, 'population')}
        />
        <Input
          name="overrides"
          label="Overrides"
          mono
          defaultValue={JSON.stringify(location?.overrides ?? {})}
          hint="displayName, defaultRadiusKm, maxRadiusKm."
          error={fieldError(state, 'overrides')}
          containerClassName="sm:col-span-2"
        />
      </div>

      <div className="flex flex-wrap items-center gap-6">
        <Checkbox
          name="featured"
          label="Featured"
          description="Editorial: promoted in discovery."
          defaultChecked={location?.featured ?? false}
        />
        <Checkbox
          name="supported"
          label="Supported"
          description="Unchecked, JEIGER does not operate here — the row stays and addresses still resolve."
          defaultChecked={location?.supported ?? true}
        />
        <Button type="submit" loading={pending}>
          {editing ? 'Save' : `Add ${kind}`}
        </Button>
      </div>

      <FormMessage
        state={state}
        success={editing ? 'Saved, and recorded in the audit log.' : 'Added.'}
      />
    </form>
  );
}

/** What `code` holds at each tier. It is not unique on its own — `(parent, slug)` is. */
function codeHint(kind: LocationKind): string {
  if (kind === 'country') return 'ISO-3166-1 alpha-2, e.g. GB.';
  if (kind === 'state') return 'ISO-3166-2 or a GeoNames admin code.';
  if (kind === 'postcode') return 'The postal code itself.';
  return 'Whatever this tier is naturally keyed by. Optional.';
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
