'use client';

/**
 * Replace a webhook endpoint's signing secret (P93c; `POST …/rotate-secret`).
 * The old secret stops verifying at once, so the button says so, and the new
 * one is drawn here once from the action's own result.
 */

import { useActionState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { rotateWebhookSecret, type SecretShown } from '@/actions/developer.actions';
import { DeveloperRefusal } from '@/components/developer/developer-parts';
import { SecretOnce } from '@/components/developer/secret-once';

export function RotateSecret({
  businessId,
  endpointId,
  csrfField,
}: {
  readonly businessId: string;
  readonly endpointId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('developer.webhooks');
  const [state, dispatch] = useActionState<ActionResult<SecretShown> | undefined, FormData>(
    rotateWebhookSecret,
    IDLE,
  );
  const [pending, startRotating] = useTransition();

  return (
    <div className="flex flex-col gap-3">
      {state?.ok === true ? (
        <SecretOnce
          subject={state.data.subject}
          secret={state.data.secret}
          testId="webhook-secret"
        />
      ) : null}
      <form
        action={dispatch}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          startRotating(() => dispatch(data));
        }}
        className="flex flex-col gap-2"
      >
        {csrfField}
        <input type="hidden" name="businessId" value={businessId} />
        <input type="hidden" name="endpointId" value={endpointId} />
        <p className="text-sm text-foreground-muted">{t('rotateHint')}</p>
        <div>
          <Button
            type="submit"
            size="sm"
            variant="secondary"
            loading={pending}
            data-testid="webhook-rotate"
          >
            {t('rotate')}
          </Button>
        </div>
        <DeveloperRefusal state={state} ownerType="business" testId="webhook-rotate-refusal" />
      </form>
    </div>
  );
}
