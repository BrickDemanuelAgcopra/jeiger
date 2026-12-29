'use client';

/**
 * An advertiser's ad credits: grant one, take one back (`ADS-4`; TASK-320).
 *
 * Each form dispatches from `onSubmit`, so a refusal — an amount that cannot
 * be read, a reason too short — keeps what was typed (P88e).
 */

import { useActionState, useTransition } from 'react';
import { AD_CREDIT_SOURCES } from '@jeiger/contracts';
import { Button, Input, Select } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { grantAdCreditAction, voidAdCreditAction } from '@/actions/ad-credits.actions';
import { FormMessage } from '@/components/form-message';
import { AD_CREDIT_SOURCE_LABELS } from '@/lib/ad-consoles';

function fieldError(state: ActionResult<unknown> | undefined, path: string): string | undefined {
  if (state === undefined || state.ok) return undefined;
  return state.fieldErrors.find((entry) => entry.path === path)?.message;
}

export function GrantCreditForm({
  csrfField,
  businessId,
  currency,
}: {
  readonly csrfField: React.ReactNode;
  readonly businessId: string;
  /** The currency the advertiser is billed in, when an entry or invoice says so. */
  readonly currency: string | undefined;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState(grantAdCreditAction, IDLE);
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
      className="flex flex-col gap-3"
      data-testid="grant-credit-form"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <div className="flex flex-wrap items-start gap-3">
        <Input
          id="credit-amount"
          name="amount"
          label="Amount"
          inputMode="decimal"
          hint="In the currency beside it, such as 25.00."
          error={fieldError(state, 'amount')}
          containerClassName="w-40"
        />
        <Input
          id="credit-currency"
          name="currency"
          label="Currency"
          maxLength={3}
          defaultValue={currency ?? ''}
          hint="The one the advertiser is billed in."
          error={fieldError(state, 'currency')}
          containerClassName="w-40"
        />
        <Select
          name="source"
          label="What it is for"
          defaultValue="goodwill"
          options={AD_CREDIT_SOURCES.map((value) => ({
            value,
            label: AD_CREDIT_SOURCE_LABELS[value],
          }))}
        />
      </div>
      <Input
        id="credit-reason"
        name="reason"
        label="Reason"
        maxLength={500}
        hint="Kept on the ledger; the advertiser reads it."
        error={fieldError(state, 'reason')}
      />
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          Grant credit
        </Button>
        <FormMessage state={state} />
      </div>
    </form>
  );
}

export function VoidCreditForm({
  csrfField,
  businessId,
  creditId,
}: {
  readonly csrfField: React.ReactNode;
  readonly businessId: string;
  readonly creditId: string;
}): React.JSX.Element {
  const [state, dispatch, pending] = useActionState(voidAdCreditAction, IDLE);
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
      className="flex flex-wrap items-end gap-2"
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="creditId" value={creditId} />
      <Input
        id={`void-reason-${creditId}`}
        name="reason"
        label="Why it is taken back"
        maxLength={500}
        error={fieldError(state, 'reason')}
        containerClassName="min-w-56"
      />
      <Button type="submit" size="sm" variant="danger" loading={pending}>
        Take back what is left
      </Button>
      <FormMessage state={state} />
    </form>
  );
}
