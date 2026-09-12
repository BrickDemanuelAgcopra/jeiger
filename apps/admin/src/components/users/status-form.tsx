'use client';

/**
 * Suspend, ban, unban, reinstate — with a reason (`AUTH-7`, feature map §38).
 *
 * ## Four verbs, not two
 *
 * `unban` reverses a ban and `reinstate` lifts a suspension. Both return an
 * account to `active`, and they are kept apart because the *record* differs: an
 * audit log that called both "reinstate" would make an appeal impossible to
 * reconstruct. The API refuses the pairing that makes no sense — `unban` on a
 * suspended account, `reinstate` on a banned one — so the form offers all four
 * and lets the server be the one that knows.
 *
 * ## The reason is required and is not a formality
 *
 * Ten characters minimum, five hundred maximum, enforced by `AdminReasonSchema`
 * on both sides. `admin_audit` is append-only; an entry reading "banned" with no
 * reason is an entry nobody can answer an appeal from, and the appeal will
 * arrive months after whoever pressed this has forgotten.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { USER_STATUS_ACTIONS } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { changeUserStatusAction, type StatusResult } from '@/actions/users.actions';
import { FormMessage } from '@/components/form-message';

export function StatusForm({
  userId,
  csrfField,
}: {
  readonly userId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<ActionResult<StatusResult> | undefined, FormData>(
    changeUserStatusAction,
    undefined,
  );

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="userId" value={userId} />

      <Select
        name="action"
        label="Action"
        defaultValue="suspend"
        options={USER_STATUS_ACTIONS.map((verb) => ({ value: verb, label: verb }))}
        hint="unban reverses a ban; reinstate lifts a suspension. They are recorded differently."
      />

      <Input
        name="reason"
        label="Reason"
        required
        minLength={10}
        maxLength={500}
        hint="At least ten characters. This is what an appeal is answered from."
        error={fieldError(state, 'reason')}
      />

      <FormMessage state={state} success="Done, and recorded in the audit log." />

      <Button type="submit" variant="danger" loading={pending}>
        Apply
      </Button>
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
