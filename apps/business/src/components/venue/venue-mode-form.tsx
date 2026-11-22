'use client';

/**
 * Booking mode — TASK-241f (`BIZ-10`, PRD §12 q1348, ADR-180 §6).
 *
 * A listing is a venue that takes booking requests (and, where it offers it,
 * instant booking and court payments), or a place an event is only held at —
 * a park, a public court — which nobody can book. Choosing "location only"
 * keeps the listing findable in the event form, labelled as such.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, RadioGroup } from '@jeiger/ui';
import type { VenueMode } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { setVenueModeAction } from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';
import { submitWithoutReset } from '@/lib/client/submit-without-reset';

export function VenueModeForm({
  businessId,
  mode,
  csrfField,
}: {
  readonly businessId: string;
  readonly mode: VenueMode;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('venue.mode');
  const tApp = useTranslations('app');
  const [state, action, pending] = useActionState<
    ActionResult<{ mode: string }> | undefined,
    FormData
  >(setVenueModeAction, IDLE);

  return (
    <form action={action} onSubmit={submitWithoutReset(action)} className="space-y-4">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <RadioGroup
        name="mode"
        aria-label={t('label')}
        defaultValue={mode}
        options={[
          { value: 'bookable', label: t('bookable'), description: t('bookableHint') },
          { value: 'location_only', label: t('locationOnly'), description: t('locationOnlyHint') },
        ]}
      />
      <FormMessage state={state} success={tApp('saved')} />
      <Button type="submit" loading={pending}>
        {tApp('save')}
      </Button>
    </form>
  );
}
