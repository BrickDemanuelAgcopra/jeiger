'use client';

/**
 * One provider's two forms (P91d · `INT-1`; ADR-120): its row — the switch, a
 * failover priority, a per-minute ceiling and, for AI, a model per capability —
 * and, for a `vault` provider, its sealed credential.
 *
 * Each control is drawn only where `IntegrationAdminService` would accept it
 * (`providerControls`), so no field here can answer `failover_unsupported`,
 * `not_ai`, `unsupported` or `secret_is_environment`.
 *
 * The row form keeps what was typed on a refusal (`useKeptForm`); the
 * credential form deliberately does not — React's reset after the action is
 * what takes the pasted secret out of the page.
 */

import { useActionState } from 'react';
import { Button, Checkbox, Input } from '@jeiger/ui';
import type { IntegrationProvider } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  clearProviderCredentialAction,
  saveProviderAction,
  setProviderCredentialAction,
} from '@/actions/integrations.actions';
import { FormMessage } from '@/components/form-message';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';
import { providerControls } from '@/lib/integration-consoles';

export function ProviderForm({
  csrfField,
  provider,
}: {
  readonly csrfField: React.ReactNode;
  readonly provider: IntegrationProvider;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(saveProviderAction);
  const controls = providerControls(provider);

  return (
    <form {...formProps} className="space-y-3" data-testid={`provider-${provider.key}`}>
      {csrfField}
      <input type="hidden" name="providerKey" value={provider.key} />
      <Checkbox
        name="enabled"
        label={`${provider.label} may be used`}
        defaultChecked={provider.enabled}
        description="Off: never called, not even as the primary."
      />
      <div className="grid gap-3 sm:grid-cols-2">
        {controls.priority ? (
          <Input
            name="priority"
            label="Failover priority"
            inputMode="numeric"
            mono
            defaultValue={provider.priority === null ? '' : String(provider.priority)}
            hint="Tried after the primary, lowest first. Blank: never a failover candidate."
            error={fieldErrorOf(result, 'priority')}
          />
        ) : null}
        <Input
          name="rateLimitPerMinute"
          label="Calls a minute, platform-wide"
          inputMode="numeric"
          mono
          defaultValue={
            provider.rateLimitPerMinute === null ? '' : String(provider.rateLimitPerMinute)
          }
          hint="Blank: no ceiling. Over it, a failover kind moves on; anything else is refused."
          error={fieldErrorOf(result, 'rateLimitPerMinute')}
        />
      </div>
      {controls.models.length === 0 ? null : (
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Failover models</legend>
          <p className="text-xs text-foreground-muted">
            The model this vendor answers with when another vendor’s call fails. A capability left
            blank is never failed over to this vendor.
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            {controls.models.map((capability) => (
              <Input
                key={capability}
                name={`models.${capability}`}
                label={capability}
                mono
                defaultValue={provider.settings.models?.[capability] ?? ''}
                error={fieldErrorOf(result, `settings.models.${capability}`)}
              />
            ))}
          </div>
        </fieldset>
      )}
      <Button type="submit" size="sm" loading={pending}>
        Save {provider.label}
      </Button>
      <FormMessage
        state={result}
        success="Saved. Every process reads the change within 15 seconds."
      />
    </form>
  );
}

type Plain = ActionResult<null> | undefined;

export function CredentialForms({
  csrfField,
  provider,
}: {
  readonly csrfField: React.ReactNode;
  readonly provider: IntegrationProvider;
}): React.JSX.Element {
  const [setState, setAction, setting] = useActionState<Plain, FormData>(
    setProviderCredentialAction,
    undefined,
  );
  const [clearState, clearAction, clearing] = useActionState<Plain, FormData>(
    clearProviderCredentialAction,
    undefined,
  );

  return (
    <div className="space-y-3">
      <form action={setAction} className="space-y-2" data-testid={`credential-${provider.key}`}>
        {csrfField}
        <input type="hidden" name="providerKey" value={provider.key} />
        <Input
          name="credential"
          type="password"
          autoComplete="off"
          label={provider.hasCredential ? 'Replace the credential' : 'Store a credential'}
          hint="Sealed at rest and never shown again — not here, not in the audit log."
          error={fieldErrorOf(setState, 'credential')}
        />
        <Button type="submit" size="sm" variant="secondary" loading={setting}>
          Store credential
        </Button>
        <FormMessage state={setState} success="Stored, sealed. It will not be shown again." />
      </form>
      {provider.hasCredential ? (
        <form action={clearAction} className="space-y-2">
          {csrfField}
          <input type="hidden" name="providerKey" value={provider.key} />
          <Button type="submit" size="sm" variant="ghost" loading={clearing}>
            Remove the credential
          </Button>
          <FormMessage state={clearState} success="Removed." />
        </form>
      ) : null}
    </div>
  );
}
