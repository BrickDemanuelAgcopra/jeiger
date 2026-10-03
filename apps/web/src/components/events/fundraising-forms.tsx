'use client';

/**
 * Pledge and withdraw on a fundraising event (`RSVP-5`; TASK-103c; feature
 * map §14 row 6; ADR-151).
 *
 * A pledge is a promise with no card and no money (q1037), so it is a plain
 * form on the event page; giving is a card payment and lives on
 * `/events/:id/donate` (`donate-checkout.tsx`), which the phone opens too.
 *
 * Both forms are same-page writes whose success **removes the form that made
 * them** — a pledge replaces the pledge form with "You pledged …", a withdrawal
 * brings it back — so the refresh draws the outcome and the forms carry no
 * success copy of their own (P101e's rule). The pledge form dispatches from
 * `onSubmit` in a transition and holds its amount in state, because React
 * resets a `<form action>` after a refusal and "you already have a pledge"
 * must not also empty the box (P88e).
 */

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useState } from 'react';
import { Button, Checkbox, Input } from '@jeiger/ui';
import type { Pledge } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { pledge, withdrawPledge } from '@/actions/giving.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';
import { FUNDRAISING_REFUSALS } from '@/lib/giving-view';
import { isKnownRefusal } from '@/lib/refusal-copy';

export function GivingRefusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('giving.refused');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(FUNDRAISING_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="giving-refusal">
      {t(result.code ?? '')}
    </p>
  );
}

export function PledgeForm({
  csrf,
  eventId,
  currency,
  deadline,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly currency: string;
  /** Already formatted in the reader's locale. */
  readonly deadline: string;
}): React.JSX.Element {
  const t = useTranslations('giving.fundraising.pledge');
  const router = useRouter();
  const [amount, setAmount] = useState('');
  const [anonymous, setAnonymous] = useState(false);
  const [result, dispatch, pending] = useActionState<ActionResult<Pledge> | undefined, FormData>(
    async (previous, form) => {
      const outcome = await pledge(previous, form);
      if (outcome.ok) router.refresh();
      return outcome;
    },
    IDLE,
  );

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => dispatch(data));
      }}
      className="flex flex-col gap-3"
      aria-labelledby="pledge-heading"
      data-testid="pledge-form"
    >
      <h3 id="pledge-heading" className="type-label">
        {t('heading')}
      </h3>
      <p className="text-sm text-foreground-muted">{t('explain', { date: deadline })}</p>
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={eventId} />
      <input type="hidden" name="currency" value={currency} />
      <Input
        name="amount"
        label={t('amount', { currency })}
        inputMode="decimal"
        autoComplete="off"
        required
        value={amount}
        onChange={(event) => setAmount(event.target.value)}
        error={errorFor(result, 'amount')}
        containerClassName="max-w-xs"
        data-testid="pledge-amount"
      />
      <Checkbox
        name="anonymous"
        label={t('anonymous')}
        checked={anonymous}
        onCheckedChange={(value) => setAnonymous(value === true)}
      />
      <Button
        type="submit"
        variant="secondary"
        loading={pending}
        className="self-start"
        data-testid="pledge-submit"
      >
        {t('submit')}
      </Button>
      <GivingRefusal result={result} />
    </form>
  );
}

export function WithdrawPledgeForm({
  csrf,
  eventId,
}: {
  readonly csrf: string;
  readonly eventId: string;
}): React.JSX.Element {
  const t = useTranslations('giving.fundraising.pledge');
  const router = useRouter();
  const [result, dispatch, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    async (previous, form) => {
      const outcome = await withdrawPledge(previous, form);
      if (outcome.ok) router.refresh();
      return outcome;
    },
    IDLE,
  );

  return (
    <form action={dispatch} className="flex flex-col gap-2" data-testid="pledge-withdraw-form">
      <CsrfField token={csrf} />
      <input type="hidden" name="eventId" value={eventId} />
      <Button
        type="submit"
        variant="secondary"
        size="sm"
        loading={pending}
        className="self-start"
        data-testid="pledge-withdraw"
      >
        {t('withdraw')}
      </Button>
      <GivingRefusal result={result} />
    </form>
  );
}
