'use client';

/**
 * Granting a plan and ending a subscription from the console (TASK-329 ·
 * `PLAN-4`). Both dispatch from `onSubmit`, so a refusal keeps what was typed
 * (P88e); both redirect on success, to a URL that says what happened.
 */

import { useActionState, useTransition } from 'react';
import { Button, Input } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { endSubscriptionAction, grantPlanAction } from '@/actions/subscriptions.actions';
import { FormMessage } from '@/components/form-message';

function fieldError(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === path)?.message;
}

export function GrantPlanForm({
  csrfField,
  planId,
  perListing,
  accountId,
}: {
  readonly csrfField: React.ReactNode;
  readonly planId: string;
  /** A business plan: the grant may be for one listing. */
  readonly perListing: boolean;
  /** The account the lookup above the form found, to start the id box with. */
  readonly accountId?: string | undefined;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState(grantPlanAction, IDLE);
  const [, startTransition] = useTransition();

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
      className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"
      data-testid="grant-plan-form"
    >
      {csrfField}
      <input type="hidden" name="planId" value={planId} />
      <Input
        id="grant-user"
        name="userId"
        label="Account id"
        mono
        defaultValue={accountId ?? ''}
        hint="The account that holds the plan. Find it above, or paste the id from the user’s page."
        error={fieldError(state, 'userId')}
      />
      {perListing ? (
        <Input
          id="grant-business"
          name="businessId"
          label="Listing id (optional)"
          mono
          hint="For one listing only. Empty grants the account’s own plan, read at every listing it owns."
          error={fieldError(state, 'businessId')}
        />
      ) : null}
      <Input
        id="grant-ends"
        name="endsOn"
        type="date"
        label="Ends (optional)"
        hint="Empty is a grant that does not expire."
        error={fieldError(state, 'endsOn')}
      />
      <div className="flex items-end">
        <Button type="submit" loading={pending}>
          Grant
        </Button>
      </div>
      <div className="sm:col-span-2 lg:col-span-4">
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function EndSubscriptionForm({
  csrfField,
  subscriptionId,
  planId,
  label,
}: {
  readonly csrfField: React.ReactNode;
  readonly subscriptionId: string;
  readonly planId: string;
  /** The button's accessible name: which row it ends. */
  readonly label: string;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState(endSubscriptionAction, IDLE);
  const [, startTransition] = useTransition();

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => {
          dispatch(data);
        });
      }}
      className="flex items-center gap-2"
    >
      {csrfField}
      <input type="hidden" name="subscriptionId" value={subscriptionId} />
      <input type="hidden" name="planId" value={planId} />
      <Button type="submit" size="sm" variant="danger" loading={pending} aria-label={label}>
        End
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
