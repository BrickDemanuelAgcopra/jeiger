'use client';

/**
 * The Travel Mode catalogue's controls (P74 · `GEO-3`; feature map §4
 * "Virtual location manager, city catalog"): offer a city, pause or resume
 * one, take one out. `permission.location.edit`, which the page checks before
 * drawing any of them — a viewer without it reads a sentence instead.
 *
 * Removing a city is not pausing it: daters already travelling there read as
 * home again at their next request, which is why the two are separate buttons
 * and the second one says so.
 */

import { useActionState } from 'react';
import { Button, Select } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { removeTravelCityAction, upsertTravelCityAction } from '@/actions/dating.actions';
import { FormMessage } from '@/components/form-message';

export function OfferCityForm({
  cities,
  csrfField,
}: {
  readonly cities: readonly { readonly id: string; readonly label: string }[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ readonly enabled: boolean }> | undefined,
    FormData
  >(upsertTravelCityAction, undefined);

  return (
    <form action={action} className="space-y-2">
      {csrfField}
      <input type="hidden" name="enabled" value="true" />
      <div className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
        <Select
          name="locationId"
          label="City to offer"
          defaultValue=""
          options={[
            { value: '', label: '— choose a city —' },
            ...cities.map((city) => ({ value: city.id, label: city.label })),
          ]}
          hint="Cities from the location database. Only a city can be a destination."
        />
        <Button type="submit" size="sm" loading={pending}>
          Offer as a destination
        </Button>
      </div>
      <FormMessage state={state} success="Offered. Daters can travel there now." />
    </form>
  );
}

export function TravelCityControls({
  locationId,
  name,
  enabled,
  csrfField,
}: {
  readonly locationId: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [toggleState, toggleAction, togglePending] = useActionState<
    ActionResult<{ readonly enabled: boolean }> | undefined,
    FormData
  >(upsertTravelCityAction, undefined);
  const [removeState, removeAction, removePending] = useActionState<
    ActionResult<{ readonly removed: true }> | undefined,
    FormData
  >(removeTravelCityAction, undefined);

  return (
    <div className="flex flex-wrap items-center gap-2">
      <form action={toggleAction}>
        {csrfField}
        <input type="hidden" name="locationId" value={locationId} />
        <input type="hidden" name="enabled" value={enabled ? 'false' : 'true'} />
        <Button
          type="submit"
          size="sm"
          variant="secondary"
          loading={togglePending}
          aria-label={`${enabled ? 'Pause' : 'Resume'} ${name}`}
        >
          {enabled ? 'Pause' : 'Resume'}
        </Button>
      </form>
      <form action={removeAction}>
        {csrfField}
        <input type="hidden" name="locationId" value={locationId} />
        <Button
          type="submit"
          size="sm"
          variant="ghost"
          loading={removePending}
          aria-label={`Remove ${name} — travellers there read as home again`}
        >
          Remove
        </Button>
      </form>
      <FormMessage state={toggleState} />
      <FormMessage state={removeState} />
    </div>
  );
}
