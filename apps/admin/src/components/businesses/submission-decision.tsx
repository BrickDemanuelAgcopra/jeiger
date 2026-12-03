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
  suggestedDuplicateId,
  csrfField,
  decided = false,
}: {
  readonly submissionId: string;
  readonly kind: string;
  /**
   * `add` and `claim` cannot be approved until the contact address is proven.
   * Only a warning: this is the state when the page rendered, and the service
   * re-checks it under the decision (`not_verified`). Disabling Approve on it
   * left a page opened before the link was clicked with a button that sent
   * nothing and said nothing (TASK-253: two presses on prod did exactly that).
   */
  readonly emailVerified: boolean;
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

      {needsEmail && !emailVerified ? (
        <p role="alert" data-slot="submission-unverified" className="text-sm text-danger">
          When this page loaded, the submission&rsquo;s contact address had not been verified, and
          an unverified one cannot be approved. Approve still asks again, so a link opened since
          then counts. The address is proven by a link the submitter opens; it expires after{' '}
          <span className="font-mono">business.submission_verify_ttl_hours</span>.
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
          state?.ok === true && state.data.businessId !== null
            ? `Approved. Listing ${state.data.businessId} is published and its submitter owns it.`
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
