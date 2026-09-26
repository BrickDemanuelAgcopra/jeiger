'use client';

/**
 * Confirm a PaymentIntent in Stripe's own iframe (P93a) — the half of a
 * promotion purchase and of a hand-paid invoice that happens after the API
 * has recorded the charge and answered its client secret.
 *
 * The card number exists in the iframe and in Stripe, never on this origin
 * (the `CardForm` header's argument). `redirect: 'if_required'` keeps the
 * person here for a plain card and still lets a 3-D Secure challenge
 * navigate. Success means **Stripe** took the payment; the API hears of it on
 * its webhook, which is why the page it lands on says what happens next
 * rather than that it has happened.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { Route } from 'next';
import { useTranslations } from 'next-intl';
import { Button } from '@jeiger/ui';

let stripePromise: Promise<Stripe | null> | undefined;

/** One instance per page load, created on first use. */
function stripeFor(publishableKey: string): Promise<Stripe | null> {
  stripePromise ??= loadStripe(publishableKey);
  return stripePromise;
}

export function StripeConfirm({
  publishableKey,
  clientSecret,
  label,
  donePath,
}: {
  readonly publishableKey: string;
  readonly clientSecret: string;
  /** The button's words, with the amount in them. */
  readonly label: string;
  /** Where a confirmed payment lands — a page carrying a closed-list `?done=`. */
  readonly donePath: string;
}): React.JSX.Element {
  return (
    <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret }}>
      <Confirm label={label} donePath={donePath} />
    </Elements>
  );
}

function Confirm({
  label,
  donePath,
}: {
  readonly label: string;
  readonly donePath: string;
}): React.JSX.Element {
  const tErrors = useTranslations('errors');
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, startConfirming] = useTransition();

  return (
    <div className="flex flex-col gap-3" data-testid="stripe-confirm">
      <PaymentElement />
      {error === undefined ? null : (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      <div>
        <Button
          type="button"
          loading={confirming}
          disabled={stripe === null || elements === null}
          data-testid="stripe-confirm-pay"
          onClick={() => {
            if (stripe === null || elements === null) return;
            setError(undefined);
            startConfirming(async () => {
              try {
                const result = await stripe.confirmPayment({
                  elements,
                  redirect: 'if_required',
                  // Used only when a bank's challenge must redirect; the page it
                  // lands on reads nothing from the query but the closed outcome.
                  confirmParams: { return_url: `${globalThis.location.origin}${donePath}` },
                });
                if (result.error !== undefined) {
                  // Stripe's own sentence names the real reason (declined, expired…).
                  setError(result.error.message ?? tErrors('generic'));
                  return;
                }
                router.push(donePath as Route);
                router.refresh();
              } catch {
                setError(tErrors('generic'));
              }
            });
          }}
        >
          {label}
        </Button>
      </div>
    </div>
  );
}
