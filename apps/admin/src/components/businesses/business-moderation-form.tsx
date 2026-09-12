'use client';

/**
 * Feature map §7's "Moderate" — the fields an administrator may edit directly.
 *
 * ## `name` is absent and that absence is the feature
 *
 * §7 puts "approve name changes" in the Super Admin column, which means a
 * rename is a `name_change` submission somebody decides. A name field here
 * would be that approval step with the approval removed — the owner would never
 * have asked, and nothing would record that a name had changed at all.
 *
 * ## Everything here is run through the owner's own validator
 *
 * `BusinessService.updateAsAdmin` calls the same update an owner's dashboard
 * calls, so the lengths, the specialty cap and the coordinate checks apply
 * identically. An administrator is not a way around a constraint; they are a
 * way past a *permission*.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { moderateBusinessAction } from '@/actions/businesses.actions';
import { FormMessage } from '@/components/form-message';
import type { AdminBusiness } from '@/lib/server/businesses';

export function BusinessModerationForm({
  business,
  csrfField,
}: {
  readonly business: AdminBusiness;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ id: string }> | undefined,
    FormData
  >(moderateBusinessAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="businessId" value={business.id} />

      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          name="description"
          label="Description"
          defaultValue={business.description ?? ''}
          containerClassName="sm:col-span-2"
          error={fieldError(state, 'description')}
        />
        <Input
          name="specialties"
          label="Specialties"
          defaultValue={business.specialties.join(', ')}
          hint="Comma-separated. business.specialties_max caps how many."
          containerClassName="sm:col-span-2"
          error={fieldError(state, 'specialties')}
        />
        <Input
          name="phone"
          label="Phone"
          mono
          defaultValue={business.phone ?? ''}
          error={fieldError(state, 'phone')}
        />
        <Input
          name="email"
          label="Email"
          mono
          defaultValue={business.email ?? ''}
          error={fieldError(state, 'email')}
        />
        <Input
          name="website"
          label="Website"
          mono
          defaultValue={business.website ?? ''}
          containerClassName="sm:col-span-2"
          error={fieldError(state, 'website')}
        />
      </div>

      <Button type="submit" loading={pending}>
        Save
      </Button>

      <FormMessage
        state={state}
        success="Saved. admin_audit has a before-and-after of the moderated fields."
      />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
