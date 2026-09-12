'use client';

/**
 * Start an impersonation (`AUTH-7`, feature map §38).
 *
 * ## The warning is the interface
 *
 * Pressing this replaces the console's own session with one that acts as
 * somebody else. Every request made afterwards is attributed to the operator in
 * the append-only log, and the console can then do nothing except end it —
 * because an impersonated session holds no administrative permission and
 * reaches no gated route. Saying that *before* the button is more useful than
 * discovering it after.
 *
 * ## It refuses some things before asking the API, and most things after
 *
 * The reason's length and "not your own account" are checked in the action, so
 * a misclick does not produce an audit row. Everything else — the subject
 * holding an internal role, the account not existing, the TTL — is the API's,
 * because those are facts about the platform rather than about this form.
 */

import { useActionState } from 'react';
import type { ImpersonationBanner } from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { impersonateAction } from '@/actions/users.actions';
import { FormMessage } from '@/components/form-message';

export function ImpersonateForm({
  userId,
  csrfField,
}: {
  readonly userId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<ImpersonationBanner> | undefined,
    FormData
  >(impersonateAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="userId" value={userId} />

      <p className="text-sm text-foreground-muted">
        This replaces your console session with one that acts as this account. While it is running
        you can do nothing here except end it, and everything it does is recorded against you. It
        expires on its own and cannot be refreshed.
      </p>

      <Input
        name="reason"
        label="Reason"
        required
        minLength={10}
        maxLength={500}
        hint="At least ten characters. Recorded against your name, not theirs."
        error={fieldError(state, 'reason')}
      />

      <FormMessage state={state} />

      <Button type="submit" variant="secondary" loading={pending}>
        Impersonate
      </Button>
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
