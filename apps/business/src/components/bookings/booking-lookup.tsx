'use client';

/**
 * TASK-288 (`BIZ-11`; PRD §12 q1498 (9)): find a booking by the reference an
 * organizer reads out at the desk (`JB-` and eight letters or digits), as The
 * Halo Hub's and OpenCourt's desks look one up. A match opens the booking.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { lookupVenueBookingAction } from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';

export function BookingLookup({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('bookings.lookup');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    lookupVenueBookingAction,
    IDLE,
  );
  return (
    <form action={action} className="flex flex-wrap items-end gap-2" data-testid="booking-lookup">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <Input
        name="reference"
        label={t('label')}
        placeholder="JB-1A2B3C4D"
        required
        maxLength={20}
      />
      <Button type="submit" variant="secondary" loading={pending}>
        {t('submit')}
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
