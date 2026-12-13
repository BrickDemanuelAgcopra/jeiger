'use client';

/**
 * Approving or rejecting a permit under review (TASK-295 · `BIZ-12` D).
 *
 * A rejection says why — the business reads the note beside its permit — so
 * the action refuses an empty one before any request. The pressed button is
 * the submitter, so `status` travels with it; the queue's filters ride as hidden
 * fields so the redirect lands on the same list with the outcome.
 *
 * Dispatched from `onSubmit` in a transition (`useKeptForm`, P88e): React resets a
 * `<form action>` after a refused submission, which would empty the note the
 * reviewer just typed.
 */

import { Button, Input } from '@jeiger/ui';

import { decidePermitAction } from '@/actions/permits.actions';
import { FormMessage } from '@/components/form-message';
import { fieldErrorOf, useKeptForm } from '@/components/use-kept-form';

export function PermitDecision({
  level,
  permitId,
  filterStatus,
  filterKind,
  csrfField,
}: {
  readonly level: 'business' | 'product';
  readonly permitId: string;
  readonly filterStatus: string;
  readonly filterKind: string | undefined;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const { result: state, pending, formProps } = useKeptForm(decidePermitAction);
  const noteError = fieldErrorOf(state, 'note');

  return (
    <form {...formProps} className="space-y-2">
      {csrfField}
      <input type="hidden" name="level" value={level} />
      <input type="hidden" name="permitId" value={permitId} />
      <input type="hidden" name="filterStatus" value={filterStatus} />
      <input type="hidden" name="filterKind" value={filterKind ?? ''} />
      <Input
        name="note"
        label="Note"
        hint="Shown to the business. Required for a rejection."
        maxLength={500}
        error={noteError}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="status" value="approved" size="sm" loading={pending}>
          Approve
        </Button>
        <Button
          type="submit"
          name="status"
          value="rejected"
          size="sm"
          variant="ghost"
          loading={pending}
        >
          Reject
        </Button>
      </div>
      {state !== undefined && !state.ok && noteError === undefined ? (
        <FormMessage state={state} />
      ) : null}
    </form>
  );
}
