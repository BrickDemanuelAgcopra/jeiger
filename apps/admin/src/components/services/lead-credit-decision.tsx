'use client';

/**
 * Decide a credit asked for an invalid sponsored lead (TASK-323 · `SVC-2`).
 *
 * Two buttons over one note: the pressed one travels as the submitter, so the
 * note typed for a rejection is never sent with an approval by mistake. The
 * form dispatches from `onSubmit`, so a refusal keeps what was typed (P88e).
 */

import { useActionState, useTransition } from 'react';
import { Button, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { decideLeadCreditAction } from '@/actions/services.actions';
import { FormMessage } from '@/components/form-message';

function fieldError(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === path)?.message;
}

export function LeadCreditDecisionForm({
  csrfField,
  leadId,
}: {
  readonly csrfField: React.ReactNode;
  readonly leadId: string;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState(decideLeadCreditAction, IDLE);
  const [, startTransition] = useTransition();

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const submitter = (event.nativeEvent as SubmitEvent).submitter;
        const data = new FormData(event.currentTarget, submitter);
        startTransition(() => {
          dispatch(data);
        });
      }}
      className="flex flex-wrap items-end gap-2"
    >
      {csrfField}
      <input type="hidden" name="leadId" value={leadId} />
      <Input
        id={`credit-note-${leadId}`}
        name="note"
        label="Note"
        maxLength={500}
        hint="Required to reject. The business reads it."
        error={fieldError(state, 'note')}
        containerClassName="min-w-64"
      />
      <Button type="submit" name="decision" value="approve" size="sm" loading={pending}>
        Approve and grant
      </Button>
      <Button
        type="submit"
        name="decision"
        value="reject"
        size="sm"
        variant="danger"
        loading={pending}
      >
        Reject
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
