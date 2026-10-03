'use client';

/**
 * The dues panel's Stripe steps (`RSVP-5`; TASK-103c; ADR-152 §3), split out
 * so `dues-panel.tsx` loads them — and Stripe.js with them — only when one is
 * drawn: importing `@stripe/stripe-js` injects its script as a side effect, and
 * the panel sits on every signed-in view of a group that takes dues.
 *
 * - **The 3-D Secure challenge** on a first payment the bank wants the member
 *   to approve: `stripe.handleNextAction` on the card already on the intent.
 *   No `PaymentElement` — that would ask for a card again.
 * - **The card step**, opened by the refusal `dues_no_saved_method`: a
 *   SetupIntent confirmed in Stripe's own iframe, then the same press again
 *   with a **new** key, after the API re-read the card from Stripe.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useRef, useState, useTransition } from 'react';
import { Button } from '@jeiger/ui';
import type { DuesPaymentResult } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { payDues, subscribeDues } from '@/actions/giving.actions';
import { startCardSetup } from '@/actions/plan.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { stripeFor } from '@/lib/client/stripe';
import { CSRF_FIELD } from '@/lib/csrf-field';
import { duesDoneKey, groupHref, type DuesPayKind } from '@/lib/giving-view';

export interface DuesStepProps {
  readonly csrf: string;
  readonly groupId: string;
  readonly slug: string;
  /** `undefined` on a deployment with no Stripe key. */
  readonly publishableKey: string | undefined;
  readonly kind: DuesPayKind;
}

/** The bank's challenge, inside its own `Elements` (mounting it needs no client secret). */
export function DuesChallenge({
  publishableKey,
  clientSecret,
}: {
  readonly publishableKey: string;
  readonly clientSecret: string;
}): React.JSX.Element {
  return (
    <Elements stripe={stripeFor(publishableKey)}>
      <Challenge clientSecret={clientSecret} />
    </Elements>
  );
}

function Challenge({ clientSecret }: { readonly clientSecret: string }): React.JSX.Element {
  const t = useTranslations('giving.dues');
  const stripe = useStripe();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>(undefined);
  const [done, setDone] = useState(false);
  const [confirming, startConfirming] = useTransition();

  if (done) {
    return (
      <output className="block text-sm" data-testid="dues-done">
        {t('done.pending')}
      </output>
    );
  }
  return (
    <div className="flex flex-col gap-2" data-testid="dues-challenge">
      <p className="text-sm font-medium">{t('confirm.heading')}</p>
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <Button
        type="button"
        className="self-start"
        loading={confirming}
        disabled={stripe === null}
        onClick={() => {
          if (stripe === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const outcome = await stripe.handleNextAction({ clientSecret });
              if (outcome.error !== undefined) {
                setError(outcome.error.message ?? t('confirm.failed'));
                return;
              }
              setDone(true);
              router.refresh();
            } catch {
              setError(t('confirm.failed'));
            }
          });
        }}
      >
        {t('confirm.pay')}
      </Button>
    </div>
  );
}

export function DuesAddCard(props: DuesStepProps): React.JSX.Element {
  const t = useTranslations('giving.dues');
  const [setup, setupAction, starting] = useActionState(startCardSetup, IDLE);

  if (setup?.ok === true && props.publishableKey !== undefined) {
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
    <form action={setupAction} className="flex flex-col gap-2" data-testid="dues-add-card">
      <CsrfField token={props.csrf} />
      <p className="text-sm text-foreground-muted">{t('card.needed')}</p>
      {props.publishableKey === undefined ? (
        <p className="text-sm text-foreground-muted">{t('noStripe')}</p>
      ) : (
        <Button type="submit" loading={starting} className="self-start">
          {t('card.add')}
        </Button>
      )}
      <FormError result={setup} />
    </form>
  );
}

function ConfirmCard(props: DuesStepProps): React.JSX.Element {
  const t = useTranslations('giving.dues');
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, startConfirming] = useTransition();
  // Saving a card is a new decision: the press after it gets its own key.
  const key = useRef<string>(crypto.randomUUID());
  const [result, dispatch, sending] = useActionState<
    ActionResult<DuesPaymentResult> | undefined,
    FormData
  >(async (previous, form) => {
    const outcome = await (props.kind === 'pay' ? payDues : subscribeDues)(previous, form);
    if (outcome.ok) router.refresh();
    return outcome;
  }, IDLE);

  if (result?.ok === true) {
    return (
      <output className="block text-sm" data-testid="dues-done">
        {t(duesDoneKey(props.kind, false, result.data))}
      </output>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-testid="dues-card-step">
      <PaymentElement />
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <FormError result={result} />
      <Button
        type="button"
        className="self-start"
        loading={confirming || sending}
        disabled={stripe === null || elements === null}
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const saved = await stripe.confirmSetup({
                elements,
                redirect: 'if_required',
                confirmParams: {
                  return_url: `${globalThis.location.origin}${groupHref(props.slug)}`,
                },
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
            form.set('groupId', props.groupId);
            form.set('slug', props.slug);
            form.set('idempotencyKey', key.current);
            form.set('afterCard', '1');
            startTransition(() => dispatch(form));
          });
        }}
      >
        {t(props.kind === 'pay' ? 'card.saveAndPay' : 'card.saveAndJoin')}
      </Button>
    </div>
  );
}
