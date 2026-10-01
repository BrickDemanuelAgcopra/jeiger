'use client';

/**
 * Create an API key or an OAuth client on one application (P93c · feature map
 * §36 row 2, "API keys, OAuth clients, scopes").
 *
 * The scope boxes are `sellableScopes` over the application's tier — exactly
 * the scopes `CredentialService` would grant — so a box the write would
 * refuse `not_in_plan` is never drawn. A key may be bound to address ranges;
 * a client may not (the client-credentials grant has no such field).
 *
 * The secret comes back in the action's result and is drawn here, once
 * (`SecretOnce`); the page's list is refreshed by the action without
 * remounting this form, so the new row appears while the secret is still on
 * screen.
 */

import { useActionState, useId, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Checkbox, Input } from '@jeiger/ui';
import type { PublicApiScope } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { createCredential, type SecretShown } from '@/actions/developer.actions';
import {
  DeveloperRefusal,
  FieldAlert,
  TEXTAREA,
  useFieldError,
} from '@/components/developer/developer-parts';
import { SecretOnce } from '@/components/developer/secret-once';
import { DEVELOPER_FIELDS as F, DEVELOPER_OWNER_FIELD } from '@/lib/developer-form';
import type { DeveloperOwner } from '@/lib/developer-nav';

export function CredentialForm({
  kind,
  owner,
  applicationId,
  scopes,
  csrfField,
}: {
  readonly kind: 'key' | 'client';
  /** A listing's portal or a Pro Network's (P100i). */
  readonly owner: DeveloperOwner;
  readonly applicationId: string;
  /** The scopes the application's tier sells, in catalogue order. */
  readonly scopes: readonly PublicApiScope[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('developer.credentials');
  const ids = useId();
  const [state, dispatch] = useActionState<ActionResult<SecretShown> | undefined, FormData>(
    createCredential,
    IDLE,
  );
  const [pending, startCreating] = useTransition();
  const errorAt = useFieldError(state);
  const testId = kind === 'key' ? 'key-create' : 'client-create';

  return (
    <div className="flex flex-col gap-4">
      {state?.ok === true ? (
        <SecretOnce
          subject={state.data.subject}
          secret={state.data.secret}
          clientId={state.data.clientId}
          testId={kind === 'key' ? 'key-secret' : 'client-secret'}
        />
      ) : null}
      <form
        action={dispatch}
        onSubmit={(event) => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          startCreating(() => dispatch(data));
        }}
        className="flex flex-col gap-4"
        data-testid={testId}
        noValidate
      >
        {csrfField}
        <input type="hidden" name={DEVELOPER_OWNER_FIELD[owner.type]} value={owner.id} />
        <input type="hidden" name="applicationId" value={applicationId} />
        <input type="hidden" name="kind" value={kind} />

        <Input
          name={F.name}
          label={kind === 'key' ? t('keyName') : t('clientName')}
          maxLength={80}
          required
          error={errorAt(F.name)}
          data-testid={`${testId}-name`}
        />
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t('scopes')}</legend>
          {scopes.map((scope) => (
            <Checkbox
              key={scope}
              name={F.scopes}
              value={scope}
              defaultChecked
              label={<span className="font-mono text-xs">{scope}</span>}
              description={t(`scopeHints.${scope.split(':')[0] ?? scope}`)}
              data-testid={`${testId}-scope-${scope}`}
            />
          ))}
          <FieldAlert message={errorAt(F.scopes)} />
        </fieldset>
        {kind === 'key' ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={`${ids}-cidrs`} className="text-sm font-medium">
              {t('cidrs')}
            </label>
            <textarea
              id={`${ids}-cidrs`}
              name={F.allowedCidrs}
              rows={2}
              aria-describedby={`${ids}-cidrs-hint`}
              className={`${TEXTAREA} font-mono`}
              data-testid={`${testId}-cidrs`}
            />
            <p id={`${ids}-cidrs-hint`} className="text-xs text-foreground-muted">
              {t('cidrsHint')}
            </p>
            <FieldAlert message={errorAt(F.allowedCidrs)} />
          </div>
        ) : null}

        <DeveloperRefusal state={state} ownerType={owner.type} testId={`${testId}-refusal`} />
        <div>
          <Button type="submit" loading={pending} data-testid={`${testId}-submit`}>
            {kind === 'key' ? t('createKey') : t('createClient')}
          </Button>
        </div>
      </form>
    </div>
  );
}
