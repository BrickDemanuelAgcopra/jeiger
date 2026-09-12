'use client';

/**
 * Reviewing and deciding an appeal (`TS-1`, feature map §38).
 *
 * ## Two steps, because an appeal under review is a promise
 *
 * Picking one up moves it to `under_review`, which tells the person who
 * appealed that somebody has it. Deciding it without that step would make the
 * status meaningless — and the API refuses a decision on an appeal nobody has
 * taken, which is that rule stated once.
 *
 * ## `overturned` does not un-ban anybody
 *
 * It lifts every restriction the case imposed and **reopens the case**. What to
 * do instead is a moderator's call rather than a state machine's: an appeal can
 * be right about the severity and wrong about the facts. The copy says so,
 * because "overturned" reads like "undone" and here it means "back on the desk".
 */

import { useActionState } from 'react';
import { Button, Input } from '@jeiger/ui';
import { ADMIN_REASON_MIN_LENGTH } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import {
  decideAppealAction,
  reviewAppealAction,
  type CaseWriteResult,
} from '@/actions/trust.actions';
import { FormMessage } from '@/components/form-message';

export function AppealReview({
  caseId,
  csrfField,
}: {
  readonly caseId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<CaseWriteResult> | undefined,
    FormData
  >(reviewAppealAction, undefined);

  return (
    <form action={action} className="flex items-center gap-3">
      {csrfField}
      <input type="hidden" name="caseId" value={caseId} />
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Pick this appeal up
      </Button>
      <span className="text-xs text-foreground-muted">
        Moves it to <span className="font-mono">under_review</span>, which is what tells the person
        who appealed that somebody has it.
      </span>
      <FormMessage state={state} success="Under review." />
    </form>
  );
}

export function AppealDecision({
  caseId,
  csrfField,
}: {
  readonly caseId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const [state, action, pending] = useActionState<
    ActionResult<CaseWriteResult> | undefined,
    FormData
  >(decideAppealAction, undefined);

  return (
    <form action={action} className="space-y-2">
      {csrfField}
      <input type="hidden" name="caseId" value={caseId} />
      <Input
        name="reason"
        label="Reason"
        required
        minLength={ADMIN_REASON_MIN_LENGTH}
        hint="Recorded against the case. It is what the person who appealed is told."
        error={fieldError(state, 'reason')}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="outcome" value="upheld" size="sm" loading={pending}>
          Uphold the decision
        </Button>
        <Button
          type="submit"
          name="outcome"
          value="overturned"
          size="sm"
          variant="secondary"
          loading={pending}
        >
          Overturn it
        </Button>
      </div>
      <p className="text-xs text-foreground-muted">
        Overturning lifts every restriction this case imposed and <strong>reopens the case</strong>{' '}
        — it does not decide what happens instead. Nobody is automatically un-banned.
      </p>
      <FormMessage state={state} success="Decided." />
    </form>
  );
}

function fieldError(state: ActionResult<unknown> | undefined, field: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === field)?.message;
}
