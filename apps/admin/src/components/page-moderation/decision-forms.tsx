'use client';

/**
 * The decisions on a business post and on a sponsor (P82b · `PAGE-1`).
 *
 * ## A button per act, never a select that picks one
 *
 * Approve, reject, take down, remove — each is its own `<form>` with its own
 * hidden `decision`/`status`, so nothing a browser sends can turn one into
 * another. The note travels with whichever button was pressed, which is also
 * why each form carries its own note field rather than sharing one: a reason
 * typed for a rejection must not be submitted with an approval.
 *
 * ## The sponsor buttons come from the shipped transition table
 *
 * `SPONSOR_TRANSITIONS` is what the service applies under the row lock, so this
 * console cannot offer a move the API would refuse — and `from` goes with the
 * write, so a queue somebody left open while a colleague decided says "that has
 * already moved on" instead of sending a 409.
 */

import { useActionState } from 'react';
import { SPONSOR_TRANSITIONS, type SponsorStatus } from '@jeiger/contracts';
import { Button, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  decideSponsorAction,
  removePostAction,
  reviewPostAction,
  type QueueOutcome,
} from '@/actions/page-moderation.actions';

type Outcome = ActionResult<QueueOutcome> | undefined;

function Failure({ state }: { readonly state: Outcome }): React.JSX.Element | null {
  if (state === undefined || state.ok) return null;
  return (
    <p role="alert" className="text-sm text-danger">
      {state.message}
    </p>
  );
}

export function PostDecisionForms({
  postId,
  csrfField,
  canDecide,
}: {
  readonly postId: string;
  readonly csrfField: React.ReactNode;
  readonly canDecide: boolean;
}): React.JSX.Element {
  const [review, reviewAction] = useActionState<Outcome, FormData>(reviewPostAction, IDLE);
  const [removal, removeAction] = useActionState<Outcome, FormData>(removePostAction, IDLE);

  if (!canDecide) {
    return (
      <p className="text-sm text-foreground-muted">
        Deciding on a post needs <code>permission.content.moderate</code>.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <form action={reviewAction} className="flex flex-wrap items-end gap-2">
        {csrfField}
        <input type="hidden" name="postId" value={postId} />
        <Input name="note" label="Note to the business" maxLength={500} />
        <Button type="submit" name="decision" value="approved" size="sm">
          Approve
        </Button>
        <Button type="submit" name="decision" value="rejected" size="sm" variant="secondary">
          Reject
        </Button>
      </form>
      <Failure state={review} />

      <form action={removeAction} className="flex flex-wrap items-end gap-2">
        {csrfField}
        <input type="hidden" name="postId" value={postId} />
        <Input name="reason" label="Why it came down" maxLength={500} />
        <Button type="submit" size="sm" variant="danger">
          Take down
        </Button>
      </form>
      <Failure state={removal} />
    </div>
  );
}

/** What a moderator may say about a post that has not been decided yet. */
const SPONSOR_LABELS: Readonly<Record<SponsorStatus, string>> = {
  pending: 'Send back for review',
  approved: 'Approve',
  rejected: 'Reject',
  removed: 'Remove',
};

export function SponsorDecisionForm({
  sponsorId,
  from,
  csrfField,
  canDecide,
}: {
  readonly sponsorId: string;
  readonly from: SponsorStatus;
  readonly csrfField: React.ReactNode;
  readonly canDecide: boolean;
}): React.JSX.Element {
  const [state, formAction] = useActionState<Outcome, FormData>(decideSponsorAction, IDLE);
  const moves = SPONSOR_TRANSITIONS[from];

  if (!canDecide) {
    return (
      <p className="text-sm text-foreground-muted">
        Deciding on a sponsor needs <code>permission.community.manage</code>.
      </p>
    );
  }

  if (moves.length === 0) {
    return <p className="text-sm text-foreground-muted">This sponsor is in a final state.</p>;
  }

  return (
    <div className="space-y-2">
      <form action={formAction} className="flex flex-wrap items-end gap-2">
        {csrfField}
        <input type="hidden" name="sponsorId" value={sponsorId} />
        <input type="hidden" name="from" value={from} />
        <Input name="note" label="Note to the organizer" maxLength={500} />
        {moves.map((status) => (
          <Button
            key={status}
            type="submit"
            name="status"
            value={status}
            size="sm"
            variant={
              status === 'approved' ? 'primary' : status === 'removed' ? 'danger' : 'secondary'
            }
          >
            {SPONSOR_LABELS[status]}
          </Button>
        ))}
      </form>
      <Failure state={state} />
    </div>
  );
}
