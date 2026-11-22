'use client';

/**
 * Booking mode, from the console — TASK-241f (`BIZ-10`, ADR-180 §6).
 *
 * A listing an operator marks "location only" is a place events are held at:
 * no booking request, instant hold or court payment ever reaches it. The tier
 * beside it (TASK-241e) is derived from the claim and the verifications.
 */

import { useActionState } from 'react';
import { Button, Select } from '@jeiger/ui';
import { VENUE_MODES } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { setBusinessVenueModeAction } from '@/actions/businesses.actions';
import { FormMessage } from '@/components/form-message';

const LABELS: Record<(typeof VENUE_MODES)[number], string> = {
  bookable: 'Bookable venue',
  location_only: 'Location only (no booking)',
};

export function VenueModeForm({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ mode: string }> | undefined,
    FormData
  >(setBusinessVenueModeAction, undefined);

  return (
    <form action={action} className="grid items-end gap-3 sm:grid-cols-[16rem_auto]">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Select
        name="mode"
        label="Booking mode"
        defaultValue="bookable"
        options={VENUE_MODES.map((value) => ({ value, label: LABELS[value] }))}
      />
      <Button type="submit" loading={pending}>
        Apply
      </Button>
      <div className="sm:col-span-2">
        <FormMessage state={state} success="Saved and audited." />
      </div>
    </form>
  );
}
