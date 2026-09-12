'use client';

/**
 * Stripe Elements — `PAY-1`'s web half, and the reason "no card data touches
 * JEIGER" is true of the architecture rather than only of the policy.
 *
 * ## What actually happens
 *
 * 1. `createSetupIntentAction` asks the API for a **client secret**, scoped to
 *    one SetupIntent. That is the only Stripe value that ever leaves the API.
 * 2. `<Elements>` mounts `<PaymentElement>`, which renders **inside an iframe
 *    served by Stripe**. This origin cannot read it, and the CSP names
 *    `js.stripe.com` in `frame-src` precisely so it can exist and nothing else
 *    can.
 * 3. `stripe.confirmSetup({ elements, redirect: 'if_required' })` exchanges the
 *    card with Stripe directly. `if_required` is what keeps the person on this
 *    page for a plain card and still lets a 3-D Secure challenge redirect.
 * 4. `syncPaymentMethodsAction` tells the API to go and **re-read** the
 *    account's methods from Stripe. JEIGER never believes a body that describes
 *    a card; it looks.
 *
 * The card number exists in the iframe and in Stripe. Not in this component,
 * not in a form field, not in a log.
 *
 * ## `loadStripe` is called once, outside the component
 *
 * Stripe's own guidance, and the reason is real: calling it per render would
 * fetch and evaluate the script repeatedly. The promise is created lazily so a
 * deployment with no publishable key never loads it at all.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { useActionState, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { createSetupIntentAction, syncPaymentMethodsAction } from '@/actions/billing.actions';
import { FormMessage } from '@/components/form-message';

let stripePromise: Promise<Stripe | null> | undefined;

/** One instance per page load, created on first use. See the header. */
function stripeFor(publishableKey: string): Promise<Stripe | null> {
  stripePromise ??= loadStripe(publishableKey);
  return stripePromise;
}

export function CardForm({
  businessId,
  publishableKey,
  csrfField,
}: {
  readonly businessId: string;
  /** `undefined` on a deployment with no Stripe key — see the empty state. */
  readonly publishableKey: string | undefined;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('billing');
  const [intentState, intentAction, intentPending] = useActionState<
    ActionResult<{ clientSecret: string }> | undefined,
    FormData
  >(createSetupIntentAction, IDLE);

  if (publishableKey === undefined) {
    // A coherent deployment state rather than an error: the other fifteen
    // screens work, and this one says the card form is not configured.
    return <p className="text-sm text-foreground-muted">{t('cardUnavailable')}</p>;
  }

  const clientSecret = intentState?.ok === true ? intentState.data.clientSecret : undefined;

  if (clientSecret === undefined) {
    return (
      <form action={intentAction} className="space-y-3">
        {csrfField}
        <FormMessage state={intentState} />
        <Button type="submit" loading={intentPending}>
          {t('addCard')}
        </Button>
      </form>
    );
  }

  return (
    <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret }}>
      <ConfirmCard businessId={businessId} csrfField={csrfField} />
    </Elements>
  );
}

/**
 * The half that needs the Elements context.
 *
 * Split out because `useStripe` and `useElements` only work below
 * `<Elements>` — a hook called in the parent would return `null` forever and
 * the button would silently do nothing.
 *
 * ## A button, not a submit
 *
 * The Stripe exchange has to finish *before* the Server Action runs, and there
 * is no way to await something in the middle of a form submission. So the
 * button confirms with Stripe, and only on success builds the `FormData` from
 * the form element — which is what picks up the CSRF field and the business id
 * — and dispatches the action itself.
 */
function ConfirmCard({
  businessId,
  csrfField,
}: {
  readonly businessId: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('billing');
  const tErrors = useTranslations('errors');
  const stripe = useStripe();
  const elements = useElements();
  const formRef = useRef<HTMLFormElement>(null);
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, startConfirming] = useTransition();

  const [syncState, syncAction] = useActionState<
    ActionResult<{ synced: true }> | undefined,
    FormData
  >(syncPaymentMethodsAction, IDLE);

  return (
    <form ref={formRef} className="space-y-3">
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <PaymentElement />

      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <FormMessage state={syncState} success={t('card')} />

      <Button
        type="button"
        loading={confirming}
        disabled={stripe === null || elements === null}
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);

          startConfirming(async () => {
            try {
              /*
               * `redirect: 'if_required'` keeps the person on this page for a
               * plain card and still lets a 3-D Secure challenge navigate away.
               * Without it Stripe always redirects, and the return would land
               * on a URL this app does not serve.
               */
              const result = await stripe.confirmSetup({ elements, redirect: 'if_required' });
              if (result.error !== undefined) {
                // Stripe's own message: it names the actual reason — declined,
                // wrong postcode, expired — which a generic string would lose.
                setError(result.error.message ?? tErrors('generic'));
                return;
              }

              // Confirmed with Stripe. Now tell the API to go and look.
              const form = formRef.current;
              if (form !== null) syncAction(new FormData(form));
            } catch {
              setError(tErrors('generic'));
            }
          });
        }}
      >
        {t('addCard')}
      </Button>
    </form>
  );
}
