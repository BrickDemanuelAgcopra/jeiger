'use client';

/**
 * Deciding one submission (`BIZ-2`, feature map §8).
 *
 * ## Three outcomes, and only one of them is terminal on the spot
 *
 * `approved` and `rejected` end it. `needs_info` is a decision that leaves the
 * submission open — the submitter is asked for more and the row keeps its
 * `decided_at` null, which is what the database CHECK pairs with the two
 * terminal statuses.
 *
 * ## `outcome` overrides what the submitter asked for
 *
 * Feature map §8's "new-listing vs existing decision". A rebrand submitted as
 * "rename my listing" can be decided as "this is a new business", and the two
 * are separate fields exactly so the override is visible as one.
 *
 * ## `duplicateOfId` is the operator's answer, not the engine's
 *
 * The engine recorded a candidate at intake and the suggestions panel recomputes
 * at today's thresholds; this field is what a human concluded. Setting it on a
 * rejection is how "we rejected this because it is that listing" becomes a fact
 * rather than a note somebody has to read.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { REBRAND_OUTCOMES } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { decideSubmissionAction, type SubmissionWriteResult } from '@/actions/businesses.actions';
import { FormMessage } from '@/components/form-message';

export function SubmissionDecision({
  submissionId,
  kind,
  emailVerified,
  approvalHeld = false,
  suggestedDuplicateId,
  csrfField,
  decided = false,
}: {
  readonly submissionId: string;
  readonly kind: string;
  /**
   * `add` and `claim` publish only once the contact address is proven. Only a
   * note: this is the state when the page rendered. An Approve pressed before
   * the link is opened is held by the service and applied the moment it is
   * (TASK-254), so the button is never dead and the press is never wasted.
   */
  readonly emailVerified: boolean;
  /** An approval is already waiting on the address (TASK-254). */
  readonly approvalHeld?: boolean;
  /** Pre-filled from the strongest suggestion, for a rejection that names it. */
  readonly suggestedDuplicateId: string | undefined;
  readonly csrfField: React.ReactNode;
  /**
   * The submission no longer moves (approved, rejected, withdrawn): the form
   * stays, so the answer that named the new listing stays on screen, and its
   * buttons go quiet (prod walk, 2026-11-22: all three stayed live).
   */
  readonly decided?: boolean;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<SubmissionWriteResult> | undefined,
    FormData
  >(decideSubmissionAction, undefined);

  const needsEmail = kind === 'add' || kind === 'claim';

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="submissionId" value={submissionId} />

      {needsEmail && !emailVerified && !decided ? (
        <p data-slot="submission-unverified" className="text-sm text-foreground-muted">
          {approvalHeld
            ? 'Approved. The listing goes live by itself the moment the submitter opens the link ' +
              'in their email; nothing more is needed here. Reject still replaces the approval.'
            : 'The submitter has not opened the confirmation link yet. Approving now is fine: the ' +
              'listing goes live the moment they open it, and an expired link is sent again.'}
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        <Select
          name="outcome"
          label="Outcome override"
          defaultValue=""
          options={[
            { value: '', label: '— as submitted —' },
            ...REBRAND_OUTCOMES.map((value) => ({ value, label: value })),
          ]}
          hint="§8's new-listing vs existing decision. Overrides what was asked for."
        />
        <Input
          name="duplicateOfId"
          label="Duplicate of"
          mono
          defaultValue={suggestedDuplicateId ?? ''}
          hint="The listing you concluded this duplicates. Recorded on the row."
          error={fieldError(state, 'duplicateOfId')}
        />
        <Input
          name="note"
          label="Note"
          hint="The submitter sees it. Required for anything but an approval."
          error={fieldError(state, 'note')}
        />
      </div>

      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="status" value="approved" loading={pending} disabled={decided}>
          Approve
        </Button>
        <Button
          type="submit"
          name="status"
          value="needs_info"
          variant="secondary"
          loading={pending}
          disabled={decided}
        >
          Ask for more
        </Button>
        <Button
          type="submit"
          name="status"
          value="rejected"
          variant="ghost"
          loading={pending}
          disabled={decided}
        >
          Reject
        </Button>
      </div>

      <FormMessage
        state={state}
        success={
          state?.ok === true && state.data.businessId !== null && state.data.status === 'approved'
            ? `Approved. Listing ${state.data.businessId} is published and its submitter owns it.`
            : state?.ok === true &&
                state.data.status === 'pending' &&
                (state.data.approvalHeldAt ?? null) !== null
              ? 'Approved. It goes live the moment the submitter confirms their address — ' +
                'nothing more to do here.'
              : 'Decided. The submitter has been told.'
        }
      />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
