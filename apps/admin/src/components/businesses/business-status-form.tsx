'use client';

/**
 * Publish, suspend or remove a listing (`BIZ-1`, feature map §7).
 *
 * The row is never deleted, whatever the outcome. Reviews, products and
 * bookings hang off a listing and all of them have to keep resolving — so
 * `removed` is a status, and what an enforcement actually does is take the
 * listing and its catalogue out of every public surface.
 *
 * The note is optional at the API and asked for here on the two outcomes that
 * take a listing down, because `admin_audit` records the change and the note is
 * the only part of it that says *why*.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { BUSINESS_STATUSES, type BusinessStatus } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { setBusinessStatusAction, type BusinessWriteResult } from '@/actions/businesses.actions';
import { FormMessage } from '@/components/form-message';

export function BusinessStatusForm({
  businessId,
  status,
  csrfField,
}: {
  readonly businessId: string;
  readonly status: BusinessStatus;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<BusinessWriteResult> | undefined,
    FormData
  >(setBusinessStatusAction, undefined);

  return (
    <form action={action} className="grid items-end gap-3 sm:grid-cols-[10rem_1fr_auto]">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Select
        name="status"
        label="Status"
        defaultValue={status}
        options={BUSINESS_STATUSES.map((value) => ({ value, label: value }))}
      />
      <Input
        name="note"
        label="Note"
        hint="Recorded in admin_audit beside the change. Say why, for anything but publishing."
        error={fieldError(state, 'note')}
      />
      <Button type="submit" loading={pending}>
        Apply
      </Button>
      <div className="sm:col-span-3">
        <FormMessage
          state={state}
          success="Changed. The row is kept — reviews, products and bookings still resolve against it."
        />
      </div>
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
