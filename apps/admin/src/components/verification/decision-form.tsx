'use client';

/**
 * Deciding a verification attempt waiting for a person (P74 · `VER-1`;
 * `permission.verification.review`).
 *
 * Approving sets the badge; rejecting needs one of `VERIFICATION_REJECTION_CODES`,
 * and the person is shown **that code's sentence** — never the reviewer's
 * words, which go to `admin_audit` as the reason. The select shows each code
 * beside the sentence it becomes, so a reviewer knows what the person reads.
 */

import { useActionState } from 'react';
import { VERIFICATION_REJECTION_CODES, VERIFICATION_REJECTION_MESSAGES } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import {
  decideAttemptAction,
  reverifyAction,
  type DecisionResult,
} from '@/actions/verification.actions';
import { FormMessage } from '@/components/form-message';

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}

export function VerificationDecisionForm({
  attemptId,
  underageSuspected,
  csrfField,
}: {
  readonly attemptId: string;
  readonly underageSuspected: boolean;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<DecisionResult> | undefined,
    FormData
  >(decideAttemptAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="attemptId" value={attemptId} />
      <div className="grid items-end gap-3 sm:grid-cols-2">
        <Select
          name="rejectionCode"
          label="Rejection code"
          defaultValue={underageSuspected ? 'underage' : ''}
          options={[
            { value: '', label: '— only for a rejection —' },
            ...VERIFICATION_REJECTION_CODES.map((code) => ({
              value: code,
              label: `${code} — “${VERIFICATION_REJECTION_MESSAGES[code]}”`,
            })),
          ]}
          hint="The person is shown the sentence, not your reason."
        />
        <Input
          name="reason"
          label="Reason"
          hint="Why — written to admin_audit. At least ten characters."
          error={fieldError(state, 'reason')}
        />
      </div>
      {fieldError(state, 'rejectionCode') === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {fieldError(state, 'rejectionCode')}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="approve" size="sm" loading={pending}>
          Approve
        </Button>
        <Button
          type="submit"
          name="decision"
          value="reject"
          size="sm"
          variant="secondary"
          loading={pending}
        >
          Reject
        </Button>
      </div>
      <FormMessage
        state={state}
        success={
          state?.ok === true
            ? `Decided: ${state.data.status}. The person has been told.`
            : undefined
        }
      />
    </form>
  );
}

export function ReverifyForm({
  userId,
  csrfField,
}: {
  readonly userId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ readonly done: true }> | undefined,
    FormData
  >(reverifyAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="userId" value={userId} />
      <div className="grid items-end gap-3 sm:grid-cols-[12rem_1fr_auto]">
        <Select
          name="kind"
          label="Badge"
          defaultValue="photo"
          options={[
            { value: 'photo', label: 'photo — selfie' },
            { value: 'id', label: 'id — government ID' },
          ]}
        />
        <Input
          name="reason"
          label="Reason"
          hint="The risk that triggered this — written to admin_audit."
          error={fieldError(state, 'reason')}
        />
        <Button type="submit" size="sm" variant="secondary" loading={pending}>
          Ask to verify again
        </Button>
      </div>
      <FormMessage
        state={state}
        success="Done. The badge is off, the person has been asked again, and the attempt costs them no retry."
      />
    </form>
  );
}
