'use client';

/**
 * Buying one consumables pack (TASK-094b · `PAY-2`; P68's `POST /me/wallet/purchases`).
 *
 * One form per pack. With a saved card the API charges it at once and the
 * action navigates; with "a new card" (or a bank challenge) the API answers a
 * PaymentIntent's client secret, and Stripe Elements confirms it in Stripe's
 * own iframe — the credits arrive with Stripe's webhook, so the page it lands
 * on says they are on their way rather than drawing them.
 *
 * The idempotency key is minted when the person presses Buy and kept across a
 * retry of the same pack and card (P56); choosing another card is another
 * decision and gets a new key. The form dispatches from `onSubmit`: React 19
 * resets a `<form action>` when the action settles, and a declined card must
 * not also forget which card was chosen (P88e).
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useRef, useState, useTransition } from 'react';
import { Button, Select } from '@jeiger/ui';
import type { PaymentMethod, PricedConsumableSku, WalletPurchaseResult } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { buyPack } from '@/actions/wallet.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';
import { stripeFor } from '@/lib/client/stripe';
import { walletPath } from '@/lib/wallet-view';

const NEW_CARD = 'new';

export interface PackCheckoutProps {
  readonly sku: PricedConsumableSku;
  /** The pack's price, already formatted by the page. */
  readonly price: string;
  readonly csrf: string;
  /** Saved methods, the preferred one first; empty offers only a new card. */
  readonly methods: readonly PaymentMethod[];
  /** `undefined` on a deployment with no Stripe key. */
  readonly publishableKey: string | undefined;
}

export function PackCheckout(props: PackCheckoutProps): React.JSX.Element {
  const t = useTranslations('wallet');
  const key = useRef<{ method: string; value: string } | null>(null);
  const [method, setMethod] = useState<string>(props.methods[0]?.id ?? NEW_CARD);
  const [result, dispatch, pending] = useActionState<
    ActionResult<WalletPurchaseResult> | undefined,
    FormData
  >(buyPack, IDLE);

  const clientSecret = result?.ok === true ? result.data.clientSecret : null;
  if (clientSecret !== null) {
    return props.publishableKey === undefined ? (
      <p className="text-sm text-foreground-muted" data-testid="wallet-no-stripe">
        {t('noStripe')}
      </p>
    ) : (
      <Elements stripe={stripeFor(props.publishableKey)} options={{ clientSecret }}>
        <ConfirmPack price={props.price} />
      </Elements>
    );
  }

  const cards = props.methods.map((saved) => ({
    value: saved.id,
    label: t('card.saved', {
      brand: saved.brand ?? saved.kind,
      last4: saved.last4 ?? '····',
    }),
  }));

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        if (key.current?.method !== method) {
          key.current = { method, value: crypto.randomUUID() };
        }
        data.set('idempotencyKey', key.current.value);
        startTransition(() => dispatch(data));
      }}
      className="flex flex-col gap-2"
      data-testid="wallet-pack-form"
    >
      <CsrfField token={props.csrf} />
      <input type="hidden" name="sku" value={props.sku.code} />
      {cards.length === 0 ? (
        <input type="hidden" name="paymentMethodId" value={NEW_CARD} />
      ) : (
        <Select
          name="paymentMethodId"
          label={t('card.label')}
          value={method}
          onChange={setMethod}
          options={[...cards, { value: NEW_CARD, label: t('card.new') }]}
        />
      )}
      <FormError result={result} />
      <Button type="submit" loading={pending} data-testid="wallet-buy">
        {t('buy', { quantity: props.sku.quantity, price: props.price })}
      </Button>
    </form>
  );
}

/**
 * Stripe Elements confirming a PaymentIntent the API created. Also the coin
 * pack checkout's step (P102c), which lands on its own page.
 */
export function ConfirmPack({
  price,
  donePath = walletPath('pending'),
}: {
  readonly price: string;
  /** Where a confirmed payment lands; the purchase arrives with Stripe's webhook. */
  readonly donePath?: string;
}): React.JSX.Element {
  const t = useTranslations('wallet');
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, startConfirming] = useTransition();

  return (
    <div className="flex flex-col gap-3" data-testid="wallet-pay-step">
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
              router.push(donePath as Route);
              router.refresh();
            } catch {
              setError(t('card.failed'));
            }
          });
        }}
      >
        {t('pay', { price })}
      </Button>
    </div>
  );
}
