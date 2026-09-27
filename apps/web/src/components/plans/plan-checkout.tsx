'use client';

/**
 * The plan screen's controls (TASK-094a · `PLAN-1`, `PLAN-3`, `PAY-1`).
 *
 * One control per plan card, chosen by `planControlOf` on the server, plus the
 * cancellation form. Three flows, each ending on the API:
 *
 * 1. **Subscribe / change** — one press with the account's default card. The
 *    API refuses `no_payment_method` when there is none, and that refusal is
 *    what opens step 2 rather than a guess made here about the account.
 * 2. **Add a card, then subscribe** — a SetupIntent's client secret, Stripe
 *    Elements in Stripe's own iframe (`confirmSetup`), then one action that has
 *    the API re-read the methods from Stripe and subscribes with a new key.
 * 3. **Buy a lifetime plan** — a PaymentIntent's client secret, confirmed with
 *    `confirmPayment`; the plan arrives with the webhook.
 *
 * Every form carries `adPromptId` when the page did, so a checkout the
 * "Remove ads" prompt started is attributed to it (P92i). The idempotency key
 * is minted when the person commits and kept across a retry of that decision.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import type { Route } from 'next';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useRef, useState, useTransition } from 'react';
import { Button, Select } from '@jeiger/ui';
import {
  PLANS_PATH,
  SUBSCRIPTION_CANCEL_REASONS,
  type LifetimePurchaseResult,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import {
  buyLifetime,
  cancelSubscription,
  startCardSetup,
  subscribe,
  subscribeAfterCard,
} from '@/actions/plan.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';
import { stripeFor } from '@/lib/client/stripe';
import { CSRF_FIELD } from '@/lib/csrf-field';
import type { PlanControl } from '@/lib/plan-view';

interface ControlProps {
  readonly control: PlanControl;
  readonly planId: string;
  readonly planName: string;
  /** The live subscription a `change` moves. */
  readonly subscriptionId: string | undefined;
  readonly csrf: string;
  readonly signedIn: boolean;
  /** `undefined` on a deployment with no Stripe key. */
  readonly publishableKey: string | undefined;
  readonly adPromptId: string | undefined;
  /** Where "Sign in" returns to — this page with its query, so the prompt survives. */
  readonly returnTo: string;
}

/** The hidden fields every checkout form sends. */
function CheckoutFields({
  csrf,
  planId,
  subscriptionId,
  adPromptId,
}: {
  readonly csrf: string;
  readonly planId: string;
  readonly subscriptionId: string | undefined;
  readonly adPromptId: string | undefined;
}): React.JSX.Element {
  return (
    <>
      <CsrfField token={csrf} />
      <input type="hidden" name="planId" value={planId} />
      {subscriptionId === undefined ? null : (
        <input type="hidden" name="subscriptionId" value={subscriptionId} />
      )}
      {adPromptId === undefined ? null : (
        <input type="hidden" name="adPromptId" value={adPromptId} data-testid="plan-ad-prompt" />
      )}
    </>
  );
}

export function PlanControlPanel(props: ControlProps): React.JSX.Element | null {
  const t = useTranslations('plans');
  const { control, signedIn, returnTo } = props;

  if (control === 'current') {
    return (
      <p className="text-sm font-medium" data-testid="plan-current">
        {t('control.current')}
      </p>
    );
  }
  if (
    control === 'free' ||
    control === 'included' ||
    control === 'unavailable' ||
    control === 'held'
  ) {
    return <p className="text-sm text-foreground-muted">{t(`control.${control}`)}</p>;
  }
  if (control === 'managed_elsewhere') {
    return <p className="text-sm text-foreground-muted">{t('control.managedElsewhere')}</p>;
  }
  if (!signedIn) {
    return (
      <Link
        href={`/login?next=${encodeURIComponent(returnTo)}` as Route}
        className="text-sm font-medium underline underline-offset-2"
        data-testid="plan-sign-in"
      >
        {t('control.signIn')}
      </Link>
    );
  }
  return control === 'buy' ? <BuyLifetime {...props} /> : <Subscribe {...props} />;
}

function Subscribe(props: ControlProps): React.JSX.Element {
  const t = useTranslations('plans');
  const key = useRef<string | null>(null);
  const [result, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    async (previous, form) => {
      key.current ??= crypto.randomUUID();
      form.set('idempotencyKey', key.current);
      return subscribe(previous, form);
    },
    IDLE,
  );

  const needsCard = result?.ok === false && result.code === 'no_payment_method';

  if (needsCard) {
    return props.publishableKey === undefined ? (
      <p className="text-sm text-foreground-muted" data-testid="plan-no-stripe">
        {t('noStripe')}
      </p>
    ) : (
      <AddCardThenSubscribe {...props} publishableKey={props.publishableKey} />
    );
  }

  return (
    <form action={action} className="flex flex-col gap-2" data-testid="plan-subscribe-form">
      <CheckoutFields
        csrf={props.csrf}
        planId={props.planId}
        subscriptionId={props.control === 'change' ? props.subscriptionId : undefined}
        adPromptId={props.adPromptId}
      />
      <FormError result={result} />
      <Button type="submit" loading={pending} data-testid="plan-subscribe">
        {props.control === 'change'
          ? t('control.change', { plan: props.planName })
          : t('control.subscribe', { plan: props.planName })}
      </Button>
    </form>
  );
}

function AddCardThenSubscribe(
  props: ControlProps & { readonly publishableKey: string },
): React.JSX.Element {
  const t = useTranslations('plans');
  const [setup, setupAction, starting] = useActionState<
    ActionResult<{ clientSecret: string }> | undefined,
    FormData
  >(startCardSetup, IDLE);

  if (setup?.ok === true) {
    return (
      <Elements
        stripe={stripeFor(props.publishableKey)}
        options={{ clientSecret: setup.data.clientSecret }}
      >
        <ConfirmCard {...props} />
      </Elements>
    );
  }

  return (
    <form action={setupAction} className="flex flex-col gap-2" data-testid="plan-add-card">
      <CsrfField token={props.csrf} />
      <p className="text-sm text-foreground-muted">{t('card.needed')}</p>
      <FormError result={setup} />
      <Button type="submit" loading={starting}>
        {t('card.add')}
      </Button>
    </form>
  );
}

function ConfirmCard(props: ControlProps): React.JSX.Element {
  const t = useTranslations('plans');
  const stripe = useStripe();
  const elements = useElements();
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, startConfirming] = useTransition();
  // Saving a card is a new decision: the subscribe after it gets its own key.
  const key = useRef<string>(crypto.randomUUID());
  const [result, dispatch, subscribing] = useActionState<ActionResult<null> | undefined, FormData>(
    subscribeAfterCard,
    IDLE,
  );

  return (
    <div className="flex flex-col gap-3" data-testid="plan-card-step">
      <PaymentElement />
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <FormError result={result} />
      <Button
        type="button"
        loading={confirming || subscribing}
        disabled={stripe === null || elements === null}
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const saved = await stripe.confirmSetup({
                elements,
                redirect: 'if_required',
                confirmParams: { return_url: `${globalThis.location.origin}${PLANS_PATH}` },
              });
              if (saved.error !== undefined) {
                setError(saved.error.message ?? t('card.failed'));
                return;
              }
            } catch {
              setError(t('card.failed'));
              return;
            }
            const form = new FormData();
            form.set(CSRF_FIELD, props.csrf);
            form.set('planId', props.planId);
            form.set('idempotencyKey', key.current);
            if (props.control === 'change' && props.subscriptionId !== undefined) {
              form.set('subscriptionId', props.subscriptionId);
            }
            if (props.adPromptId !== undefined) form.set('adPromptId', props.adPromptId);
            startTransition(() => dispatch(form));
          });
        }}
      >
        {t('card.saveAndSubscribe', { plan: props.planName })}
      </Button>
    </div>
  );
}

function BuyLifetime(props: ControlProps): React.JSX.Element {
  const t = useTranslations('plans');
  const key = useRef<string | null>(null);
  const [result, action, pending] = useActionState<
    ActionResult<LifetimePurchaseResult> | undefined,
    FormData
  >(async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    return buyLifetime(previous, form);
  }, IDLE);

  const clientSecret = result?.ok === true ? result.data.clientSecret : null;
  if (result?.ok === true && clientSecret === null) {
    return <p className="text-sm">{t('outcome.purchased')}</p>;
  }
  if (clientSecret !== null) {
    return props.publishableKey === undefined ? (
      <p className="text-sm text-foreground-muted" data-testid="plan-no-stripe">
        {t('noStripe')}
      </p>
    ) : (
      <Elements stripe={stripeFor(props.publishableKey)} options={{ clientSecret }}>
        <ConfirmPurchase planName={props.planName} />
      </Elements>
    );
  }

  return (
    <form action={action} className="flex flex-col gap-2" data-testid="plan-buy-form">
      <CheckoutFields
        csrf={props.csrf}
        planId={props.planId}
        subscriptionId={undefined}
        adPromptId={props.adPromptId}
      />
      <FormError result={result} />
      <Button type="submit" loading={pending} data-testid="plan-buy">
        {t('control.buy', { plan: props.planName })}
      </Button>
    </form>
  );
}

function ConfirmPurchase({ planName }: { readonly planName: string }): React.JSX.Element {
  const t = useTranslations('plans');
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, startConfirming] = useTransition();
  const donePath = `${PLANS_PATH}?done=purchased` as Route;

  return (
    <div className="flex flex-col gap-3" data-testid="plan-pay-step">
      <PaymentElement />
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Button
        type="button"
        loading={confirming}
        disabled={stripe === null || elements === null}
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const paid = await stripe.confirmPayment({
                elements,
                redirect: 'if_required',
                confirmParams: { return_url: `${globalThis.location.origin}${donePath}` },
              });
              if (paid.error !== undefined) {
                setError(paid.error.message ?? t('card.failed'));
                return;
              }
              router.push(donePath);
              router.refresh();
            } catch {
              setError(t('card.failed'));
            }
          });
        }}
      >
        {t('pay', { plan: planName })}
      </Button>
    </div>
  );
}

/** `PLAN-3`'s cancellation, with the reason the API requires. */
export function CancelPanel({
  csrf,
  subscriptionId,
}: {
  readonly csrf: string;
  readonly subscriptionId: string;
}): React.JSX.Element {
  const t = useTranslations('plans.cancel');
  const [result, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    cancelSubscription,
    IDLE,
  );
  // Held in state and dispatched from `onSubmit`: React 19 resets a
  // `<form action>` when the action settles, a refusal included, and "tell us
  // why" refused for an empty comment must not also empty the reason (P88e).
  const [reason, setReason] = useState<string>('too_expensive');
  const [comment, setComment] = useState<string>('');

  return (
    <form
      action={action}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => action(data));
      }}
      className="flex max-w-md flex-col gap-3"
      data-testid="plan-cancel-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="subscriptionId" value={subscriptionId} />
      <FormError result={result} />
      <Select
        name="reason"
        label={t('reason')}
        value={reason}
        onChange={setReason}
        options={SUBSCRIPTION_CANCEL_REASONS.map((value) => ({
          value,
          label: t(`reasons.${value}`),
        }))}
      />
      <label className="flex flex-col gap-1 text-sm">
        <span>{t('comment')}</span>
        <textarea
          name="comment"
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          rows={3}
          maxLength={1_000}
          aria-describedby={
            errorFor(result, 'comment') === undefined ? undefined : 'cancel-comment-error'
          }
          className="rounded-md border border-border bg-surface px-3 py-2"
        />
      </label>
      {errorFor(result, 'comment') === undefined ? null : (
        <p id="cancel-comment-error" className="text-sm text-danger">
          {errorFor(result, 'comment')}
        </p>
      )}
      <Button type="submit" variant="secondary" loading={pending} data-testid="plan-cancel">
        {t('submit')}
      </Button>
    </form>
  );
}
