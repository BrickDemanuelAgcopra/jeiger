'use client';

/**
 * What a moderator may do to one case (`TS-1`, feature map §38).
 *
 * ## The buttons are drawn from `allowedActions`, which the API resolved
 *
 * `ENFORCEMENT_PERMISSION` maps each of the thirteen enforcement actions onto a
 * permission that already exists in the RBAC catalogue, and the case detail
 * resolves that map for this operator. Rendering anything else — every action,
 * or a guess from a role — would offer a control the API then refuses, and on a
 * moderation screen that means somebody who believes they have acted and has
 * not.
 *
 * ## Act and decide are one form with one checkbox
 *
 * The body is identical; the only difference is whether the case closes. Two
 * forms would be two copies of the reason field, and a reason typed into the
 * wrong one is the kind of mistake that produces an unexplained ban.
 *
 * The *action* decides the closing status — `ignore` dismisses, everything else
 * actions — so a ban cannot be filed under "dismissed".
 */

import { useActionState } from 'react';
import { Button, Checkbox, Input, Select } from '@jeiger/ui';
import {
  ADMIN_REASON_MIN_LENGTH,
  CASE_ENTITY_TYPES,
  type EnforcementAction,
} from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  addCaseNoteAction,
  assignCaseAction,
  enforceAction,
  escalateCaseAction,
  reopenCaseAction,
  type CaseWriteResult,
} from '@/actions/trust.actions';
import { FormMessage } from '@/components/form-message';

type CaseAction = ActionResult<CaseWriteResult> | undefined;

export function CaseAssignment({
  caseId,
  assigneeId,
  operatorId,
  csrfField,
}: {
  readonly caseId: string;
  readonly assigneeId: string | null;
  readonly operatorId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<CaseAction, FormData>(
    assignCaseAction,
    undefined,
  );

  const mine = assigneeId === operatorId;

  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      {csrfField}
      <input type="hidden" name="caseId" value={caseId} />
      {/* Taking it posts the operator's own id; handing it back posts nothing,
          which the action reads as null and the API moves to `open`. */}
      <input type="hidden" name="assigneeId" value={mine ? '' : operatorId} />
      <Button type="submit" size="sm" variant={mine ? 'ghost' : 'primary'} loading={pending}>
        {mine ? 'Hand it back to the queue' : 'Take this case'}
      </Button>
      <span className="text-xs text-foreground-muted">
        {assigneeId === null
          ? 'Unassigned. Taking it moves the case to in_review.'
          : mine
            ? 'Assigned to you.'
            : `Assigned to ${assigneeId}. Taking it reassigns.`}
      </span>
      <FormMessage state={state} success="Assignment changed." />
    </form>
  );
}

export function CaseNoteForm({
  caseId,
  csrfField,
}: {
  readonly caseId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<CaseAction, FormData>(
    addCaseNoteAction,
    undefined,
  );

  return (
    <form action={action} className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
      {csrfField}
      <input type="hidden" name="caseId" value={caseId} />
      <Input
        name="body"
        label="Note"
        required
        hint="Internal. Never shown to a reporter or to the subject, and never included in a data export."
        error={fieldError(state, 'body')}
      />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Add note
      </Button>
      <FormMessage state={state} success="Noted." />
    </form>
  );
}

export function CaseEscalation({
  caseId,
  tier,
  csrfField,
}: {
  readonly caseId: string;
  readonly tier: number;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<CaseAction, FormData>(
    escalateCaseAction,
    undefined,
  );

  return (
    <form action={action} className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
      {csrfField}
      <input type="hidden" name="caseId" value={caseId} />
      <Input
        name="reason"
        label="Reason"
        required
        minLength={ADMIN_REASON_MIN_LENGTH}
        hint={`Currently tier ${tier}. Escalating clears the assignee and returns it to the queue; trust.case_max_tier bounds how far it can go.`}
        error={fieldError(state, 'reason')}
      />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Escalate
      </Button>
      <FormMessage state={state} success="Escalated." />
    </form>
  );
}

export function CaseReopen({
  caseId,
  csrfField,
}: {
  readonly caseId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<CaseAction, FormData>(
    reopenCaseAction,
    undefined,
  );

  return (
    <form action={action} className="grid items-end gap-3 sm:grid-cols-[1fr_auto]">
      {csrfField}
      <input type="hidden" name="caseId" value={caseId} />
      <Input
        name="reason"
        label="Reason"
        required
        minLength={ADMIN_REASON_MIN_LENGTH}
        hint="New evidence, or an overturned appeal. The case returns as `reopened` rather than `open`."
        error={fieldError(state, 'reason')}
      />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Reopen
      </Button>
      <FormMessage state={state} success="Reopened." />
    </form>
  );
}

export function CaseEnforcement({
  caseId,
  allowed,
  csrfField,
}: {
  readonly caseId: string;
  /** What the API says this operator may do to this case. */
  readonly allowed: readonly EnforcementAction[];
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<CaseAction, FormData>(enforceAction, undefined);

  if (allowed.length === 0) {
    return (
      <output className="block text-sm text-foreground-muted">
        You may read this case and take no action on it. Which actions an operator may take is
        decided per action by <span className="font-mono">ENFORCEMENT_PERMISSION</span>, against
        permissions that already exist in the catalogue — so this is a grant you do not hold rather
        than a control that failed to render.
      </output>
    );
  }

  return (
    <form action={action} className="space-y-3">
      {csrfField}
      <input type="hidden" name="caseId" value={caseId} />

      <div className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Select
          name="action"
          label="Action"
          options={allowed.map((value) => ({ value, label: value }))}
          hint="Only the actions you may take are listed."
        />
        <Input
          name="durationDays"
          label="Duration (days)"
          type="number"
          min={1}
          max={3650}
          mono
          hint="For the time-bounded restrictions. Empty uses trust.restriction_default_days."
          error={fieldError(state, 'durationDays')}
        />
        <Select
          name="targetType"
          label="Target type"
          defaultValue=""
          options={[
            { value: '', label: '— the case’s own subject —' },
            ...CASE_ENTITY_TYPES.map((value) => ({ value, label: value })),
          ]}
          hint="For removing one item rather than the whole subject."
        />
        <Input
          name="targetId"
          label="Target id"
          mono
          hint="With a target type: the one photo, message or review."
          error={fieldError(state, 'targetId')}
        />
      </div>

      <Input
        name="reason"
        label="Reason"
        required
        minLength={ADMIN_REASON_MIN_LENGTH}
        hint={`At least ${ADMIN_REASON_MIN_LENGTH} characters. It lands in admin_audit in the same transaction as the action, and it is what an appeal is decided against.`}
        error={fieldError(state, 'reason')}
      />

      <div className="flex flex-wrap items-center gap-6">
        <Checkbox
          name="close"
          label="Close the case"
          description="The action decides the closing status — ignore dismisses, everything else actions — so a ban cannot be filed under “dismissed”."
        />
        <Button type="submit" loading={pending}>
          Take this action
        </Button>
      </div>

      <FormMessage state={state} success="Recorded, and written to the audit log." />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
