'use client';

/**
 * Integrations ▸ APIs/Keys/OAuth — the abuse controls (feature map §39 "abuse
 * controls"; P91a's `/admin/api/*`; P91d · TASK-091d; ADR-118).
 *
 * Three verbs, each the API's and each audited there: suspend an application
 * (every credential it holds is refused), lift the suspension, revoke one key
 * or OAuth client. Each removes the button that made it, so each action
 * redirects with a closed-list outcome the page renders (P52).
 *
 * The suspension reason keeps what was typed on a refusal (`useKeptForm`) —
 * the business reads it on its portal, so it is worth not retyping.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import {
  reinstateApplicationAction,
  revokeCredentialAction,
  suspendApplicationAction,
} from '@/actions/api-plans.actions';
import { FormMessage } from '@/components/form-message';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';

type Never = ActionResult<never> | undefined;

export function SuspendForm({
  csrfField,
  applicationId,
}: {
  readonly csrfField: React.ReactNode;
  readonly applicationId: string;
}): React.JSX.Element {
  const { result, pending, formProps } = useKeptForm(suspendApplicationAction);
  return (
    <form {...formProps} className="space-y-2" data-testid="suspend-application">
      {csrfField}
      <input type="hidden" name="applicationId" value={applicationId} />
      <Input
        name="reason"
        label="Why"
        required
        minLength={3}
        maxLength={500}
        hint="Shown to the business on its developer portal."
        error={fieldErrorOf(result, 'reason')}
      />
      <Button type="submit" size="sm" variant="danger" loading={pending}>
        Suspend application
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function ReinstateForm({
  csrfField,
  applicationId,
}: {
  readonly csrfField: React.ReactNode;
  readonly applicationId: string;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<Never, FormData>(
    reinstateApplicationAction,
    undefined,
  );
  return (
    <form action={action} className="space-y-2">
      {csrfField}
      <input type="hidden" name="applicationId" value={applicationId} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Lift the suspension
      </Button>
      <FormMessage state={result} />
    </form>
  );
}

export function RevokeForm({
  csrfField,
  applicationId,
  credentialId,
  kind,
  name,
}: {
  readonly csrfField: React.ReactNode;
  readonly applicationId: string;
  readonly credentialId: string;
  readonly kind: 'key' | 'client';
  readonly name: string;
}): React.JSX.Element {
  const [result, action, pending] = useActionState<Never, FormData>(
    revokeCredentialAction,
    undefined,
  );
  return (
    <form action={action} className="space-y-1">
      {csrfField}
      <input type="hidden" name="applicationId" value={applicationId} />
      <input type="hidden" name="credentialId" value={credentialId} />
      <input type="hidden" name="kind" value={kind} />
      <Button type="submit" size="sm" variant="ghost" loading={pending}>
        Revoke {name}
      </Button>
      <FormMessage state={result} />
    </form>
  );
}
