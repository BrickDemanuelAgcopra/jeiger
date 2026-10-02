'use client';

/**
 * Create a Conversion API key (P101k · `ADS-3` over P101d). The secret is in
 * the create's own answer and never again — the API keeps a hash — so it is
 * drawn here once from the action's result (`SecretOnce`, the developer
 * portal's), and the list above refreshes without remounting this form.
 */

import { useActionState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  createConversionKeyAction,
  type ConversionKeyShown,
} from '@/actions/organization-ads.actions';
import { SecretOnce } from '@/components/developer/secret-once';

export function ConversionKeyCreate({
  organizationId,
  csrfField,
}: {
  readonly organizationId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('organizations.ads.attribution');
  const [state, dispatch] = useActionState<ActionResult<ConversionKeyShown> | undefined, FormData>(
    createConversionKeyAction,
    IDLE,
  );
  const [pending, startCreating] = useTransition();

  return (
    <div className="flex flex-col gap-3">
      {state?.ok === true ? (
        <SecretOnce
          subject={t('keySubject')}
          secret={state.data.secret}
          testId="conversion-secret"
        />
      ) : null}
      <form
        action={dispatch}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          startCreating(() => dispatch(data));
        }}
        className="flex flex-col gap-2"
      >
        {csrfField}
        <input type="hidden" name="organizationId" value={organizationId} />
        <div>
          <Button type="submit" size="sm" loading={pending} data-testid="conversion-key-create">
            {t('createKey')}
          </Button>
        </div>
        {state?.ok === false ? (
          <p
            role="alert"
            className="text-sm text-danger"
            data-testid="conversion-key-refusal"
            data-code={state.code}
          >
            {state.message}
          </p>
        ) : null}
      </form>
    </div>
  );
}
