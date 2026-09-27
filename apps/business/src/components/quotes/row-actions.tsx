'use client';

/**
 * One-button rows: claiming a Nearby Job, and deciding an appointment
 * (P93b). Each row shares one `useActionState` across its small forms (P81b);
 * success redirects, so the only answer drawn here is a refusal.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';
import type { AppointmentDecision } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { claimNearbyJob, decideAppointment } from '@/actions/quotes.actions';
import { QuotesRefusal } from '@/components/quotes/quotes-parts';

/**
 * Ask for a Nearby Job's lead. `@Requires('raq')` on the route: drawn, and the
 * write answers (`nearby_full`, `not_nearby`, `not_accepting`, or a step).
 */
export function ClaimJob({
  businessId,
  projectId,
  csrfField,
}: {
  readonly businessId: string;
  readonly projectId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('quotes');
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    claimNearbyJob,
    IDLE,
  );
  return (
    <div className="flex flex-col gap-1">
      <form action={action}>
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="projectId" value={projectId} />
        <Button type="submit" size="sm" loading={pending} data-testid={`nearby-claim-${projectId}`}>
          {t('nearby.claim')}
        </Button>
      </form>
      <QuotesRefusal state={state} testId={`nearby-refusal-${projectId}`} />
    </div>
  );
}

/** Confirm, decline, cancel, complete — `appointmentDecisionsFor(status)`, never gated. */
export function AppointmentActions({
  businessId,
  appointmentId,
  offered,
  csrfField,
}: {
  readonly businessId: string;
  readonly appointmentId: string;
  readonly offered: readonly AppointmentDecision[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('quotes');
  const [state, action, pending] = useActionState<ActionResult<never> | undefined, FormData>(
    decideAppointment,
    IDLE,
  );

  if (offered.length === 0) {
    return (
      <p
        className="text-sm text-foreground-muted"
        data-testid={`appointment-settled-${appointmentId}`}
      >
        {t('appointments.nothing')}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {offered.map((decision) => (
          <form key={decision} action={action}>
            {csrfField}
            <input type="hidden" name="businessId" value={businessId} />
            <input type="hidden" name="appointmentId" value={appointmentId} />
            <input type="hidden" name="decision" value={decision} />
            <Button
              type="submit"
              size="sm"
              variant={decision === 'confirm' || decision === 'complete' ? 'primary' : 'secondary'}
              loading={pending}
              data-testid={`appointment-${decision}-${appointmentId}`}
            >
              {t(`decisions.${decision}`)}
            </Button>
          </form>
        ))}
      </div>
      <QuotesRefusal state={state} testId={`appointment-refusal-${appointmentId}`} />
    </div>
  );
}
