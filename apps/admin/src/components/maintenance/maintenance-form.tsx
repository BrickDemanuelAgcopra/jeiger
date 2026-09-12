'use client';

/**
 * The switch that takes the platform offline.
 *
 * ## Typing the word, not clicking a toggle
 *
 * This is the only control in the console whose effect is "everybody outside
 * `maintenance.allowed_roles` sees a maintenance page". A toggle beside twenty
 * other toggles is a toggle somebody flips while scrolling, so turning it *on*
 * requires the word; turning it off does not, because getting the platform back
 * should never be gated behind typing.
 *
 * ## The lock-out warning is a check, not a paragraph
 *
 * `maintenance.allowed_roles` defaults to `['super_admin']`. An operator
 * holding any other internal role who turns maintenance on loses the console
 * they turned it on from, and the way back is `psql`. `setMaintenanceAction`
 * reads the current value of that key and refuses unless the operator's own
 * roles are in it — with an override, because a platform that cannot be taken
 * offline by the person on call is its own kind of incident.
 */

import { useActionState, useState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { setMaintenanceAction, type MaintenanceResult } from '@/actions/maintenance.actions';
import { FormMessage } from '@/components/form-message';
import { MAINTENANCE_CONFIRMATION } from '@/lib/maintenance';

export function MaintenanceForm({
  enabled,
  csrfField,
}: {
  /** The value in force at `global`, as the catalogue resolves it. */
  readonly enabled: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<MaintenanceResult> | undefined,
    FormData
  >(setMaintenanceAction, undefined);

  // Which direction the form is currently offering. Held in state so the
  // confirmation field appears before the submit rather than after a refusal.
  const [turningOn, setTurningOn] = useState(!enabled);

  return (
    <form action={action} className="space-y-4">
      {csrfField}

      <fieldset className="space-y-2">
        <legend className="text-sm font-medium">Maintenance mode</legend>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name="enabled"
            value=""
            defaultChecked={!turningOn}
            onChange={() => setTurningOn(false)}
          />
          <span>Off — the platform serves normally.</span>
        </label>

        <label className="flex items-center gap-2 text-sm">
          <input
            type="radio"
            name="enabled"
            value="on"
            defaultChecked={turningOn}
            onChange={() => setTurningOn(true)}
          />
          <span>
            On — everyone outside <span className="font-mono">maintenance.allowed_roles</span> sees
            the maintenance response.
          </span>
        </label>
      </fieldset>

      {turningOn ? (
        <div className="space-y-3 rounded-card border border-warning bg-warning-soft p-4">
          <Input
            name="confirm"
            label={`Type ${MAINTENANCE_CONFIRMATION} to confirm`}
            mono
            autoComplete="off"
            error={fieldError(state, 'confirm')}
          />
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" name="override" className="mt-1" />
            <span>
              Proceed even if none of my roles are in{' '}
              <span className="font-mono">maintenance.allowed_roles</span>. This will lock me out of
              this console, and the way back is a database write.
            </span>
          </label>
        </div>
      ) : null}

      <FormMessage
        state={state}
        success={
          state?.ok === true && (state.data as MaintenanceResult).enabled
            ? 'Maintenance mode is on. The change is in the audit log.'
            : 'Maintenance mode is off. The change is in the audit log.'
        }
      />

      <Button type="submit" variant={turningOn ? 'danger' : 'primary'} loading={pending}>
        {turningOn ? 'Take the platform offline' : 'Bring the platform back'}
      </Button>
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
