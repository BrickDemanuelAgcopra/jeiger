'use client';

/**
 * The three decisions §10 gives an administrator over a group, on one screen
 * and deliberately not on one form.
 *
 * *Approve/reject* is the approval queue and only moves a `pending` group.
 * *Status* is the state machine every organizer also drives — an administrator
 * has more reachable transitions (only they leave `suspended`), not a different
 * machine. *Transfer* is the recovery path for a group whose organizer has
 * gone. Three decisions, three audit entries, three forms: a single "save"
 * would make "why was this group closed" unanswerable.
 *
 * ## Drawn from a permission, never from a role
 *
 * `canManage` is `can(session, 'permission.community.manage')`, resolved once
 * by the page. A Read-only Auditor holds `permission.community.read` — which is
 * what the tables on this screen are read with — and not this, so it sees
 * everything and no controls. That is the whole point of P55's split, and it is
 * true by construction rather than by a list of roles this file would carry.
 */

import { useActionState } from 'react';
import { Button, Input, Select } from '@jeiger/ui';
import { GROUP_STATUSES, type AdminGroup } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  decideGroupAction,
  setGroupStatusAction,
  transferGroupAction,
  type GroupWriteResult,
} from '@/actions/community.actions';
import { FormMessage } from '@/components/form-message';

type Result = ActionResult<GroupWriteResult> | undefined;

export function GroupDecisionForm({
  group,
  csrfField,
}: {
  readonly group: AdminGroup;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(decideGroupAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="groupId" value={group.id} />
      <div className="grid gap-1.5">
        <label htmlFor={`decision-note-${group.id}`} className="type-caption text-foreground-muted">
          Reason
        </label>
        {/*
         * Not `required`: the browser cannot know which button was pressed, and
         * only a *rejection* needs a reason. The action is the authority and
         * refuses a reasonless rejection with the message on this field — which
         * is what stops an optional-looking box from losing somebody's note.
         */}
        <textarea
          id={`decision-note-${group.id}`}
          name="note"
          rows={3}
          placeholder="Required on a rejection; the organizer reads it. Recorded either way."
          className="w-full rounded-card border border-border bg-surface p-2 text-sm text-foreground outline-none"
        />
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="decision" value="approve" disabled={pending}>
          Approve
        </Button>
        <Button type="submit" name="decision" value="reject" variant="secondary" disabled={pending}>
          Reject
        </Button>
      </div>
      <FormMessage state={state} />
    </form>
  );
}

export function GroupStatusForm({
  group,
  csrfField,
}: {
  readonly group: AdminGroup;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(
    setGroupStatusAction,
    undefined,
  );

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="groupId" value={group.id} />
      <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
        <Select
          name="status"
          label="Status"
          defaultValue={group.status}
          /*
           * Every status is offered and the API refuses the ones
           * `canTransitionGroup` does not allow from here. A console that
           * filtered the list would be a second copy of the state machine, and
           * the second copy is always the one that goes stale.
           */
          options={GROUP_STATUSES.map((value) => ({ value, label: value }))}
        />
        <Input name="note" label="Note" placeholder="Recorded on the row and in admin_audit." />
      </div>
      <Button type="submit" variant="secondary" disabled={pending}>
        Change status
      </Button>
      <FormMessage state={state} />
    </form>
  );
}

export function GroupTransferForm({
  group,
  csrfField,
}: {
  readonly group: AdminGroup;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<Result, FormData>(transferGroupAction, undefined);

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="groupId" value={group.id} />
      <Input
        name="userId"
        label="New Primary Organizer"
        placeholder="Account id"
        defaultValue=""
      />
      <Button type="submit" variant="secondary" disabled={pending}>
        Force transfer
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
