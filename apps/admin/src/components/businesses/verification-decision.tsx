'use client';

/**
 * Deciding a verification, and running the expiry sweep (`VER-2`, `BIZ-3`).
 *
 * ## Approving sets the badge in the same transaction
 *
 * `verified_at` or `license_verified_at` is written on the listing alongside
 * the decision, so the badge and the evidence cannot disagree. A two-step
 * version of this — decide, then badge — is how a listing ends up showing
 * "verified" against a rejected document.
 *
 * ## The expiry date belongs to the document, not to the decision
 *
 * A licence expires; the badge expires with it. `expiresAt` is offered on the
 * approval because the reviewer is looking at the document and is the only
 * person who can read the date off it.
 *
 * ## The sweep is a button as well as a job
 *
 * "The licence lapsed last night and the badge is still showing" is something
 * somebody notices before the next scheduled run.
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';

import type { ActionResult } from '@/actions/action-result';
import { decideVerificationAction, expireVerificationsAction } from '@/actions/businesses.actions';
import { FormMessage } from '@/components/form-message';

export function VerificationDecision({
  verificationId,
  expiresAt,
  csrfField,
}: {
  readonly verificationId: string;
  readonly expiresAt: string | null;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ id: string; status: string }> | undefined,
    FormData
  >(decideVerificationAction, undefined);

  return (
    <form action={action} className="space-y-2">
      {csrfField}
      <input type="hidden" name="verificationId" value={verificationId} />
      <div className="grid items-end gap-2 sm:grid-cols-2">
        <Input
          name="expiresAt"
          label="Document expires"
          mono
          defaultValue={expiresAt ?? ''}
          hint="ISO instant, off the document. The badge expires with it."
          error={fieldError(state, 'expiresAt')}
        />
        <Input
          name="note"
          label="Note"
          hint="Recorded on the row. Say why, for a rejection."
          error={fieldError(state, 'note')}
        />
      </div>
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
      <FormMessage
        state={state}
        success="Decided. The badge was set on the listing in the same transaction."
      />
    </form>
  );
}

export function ExpireVerificationsButton({
  csrfField,
}: {
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<{ expired: number }> | undefined,
    FormData
  >(expireVerificationsAction, undefined);

  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      {csrfField}
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Run the expiry sweep now
      </Button>
      <span className="text-xs text-foreground-muted">
        Expires every approved verification past its document&rsquo;s date, and takes the badge with
        it.
      </span>
      <FormMessage
        state={state}
        success={
          state?.ok === true ? `Swept — ${state.data.expired} verification(s) expired.` : undefined
        }
      />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
