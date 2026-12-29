'use client';

/**
 * Buy one voucher offer (TASK-338 · `PAY-4`).
 *
 * Two steps on one card: "Buy" starts the purchase and answers the payment
 * form; "Pay" confirms the card with Stripe, then asks the API to read the
 * payment, which is what makes the voucher active. The price shown is the
 * offer's; the API fixes it on the voucher, so nothing typed here sets it.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useRef, useState, useTransition } from 'react';
import { Button } from '@jeiger/ui';
import type { VoucherPurchase } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { buyVoucher, confirmVoucher } from '@/actions/voucher.actions';
import { CsrfField } from '@/components/forms/form-parts';
import { stripeFor } from '@/lib/client/stripe';
import { CSRF_FIELD } from '@/lib/csrf-field';
import { MY_VOUCHERS_PATH } from '@/lib/voucher-view';

export function VoucherBuy({
  csrf,
  offerId,
  price,
  publishableKey,
}: {
  readonly csrf: string;
  readonly offerId: string;
  /** The price, already formatted. */
  readonly price: string;
  /** `undefined` on a deployment with no Stripe key; the card then says so. */
  readonly publishableKey: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('vouchers.buy');
  const key = useRef<string | null>(null);
  const [result, dispatch, pending] = useActionState<
    ActionResult<VoucherPurchase> | undefined,
    FormData
  >(async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    return buyVoucher(previous, form);
  }, IDLE);

  const secret = result?.ok === true ? result.data.clientSecret : null;
  if (result?.ok === true && secret !== null && publishableKey !== undefined) {
    return (
      <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret: secret }}>
        <ConfirmVoucher csrf={csrf} voucherId={result.data.voucherId} price={price} />
      </Elements>
    );
  }

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => dispatch(data));
      }}
      className="flex flex-col gap-2"
      data-testid="voucher-buy-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="offerId" value={offerId} />
      {publishableKey === undefined ? (
        <output className="block text-sm text-foreground-muted">{t('noStripe')}</output>
      ) : (
        <Button type="submit" loading={pending} className="self-start">
          {t('buy', { price })}
        </Button>
      )}
      {result !== undefined && !result.ok ? (
        <p role="alert" className="text-sm text-danger">
          {result.code === 'unauthenticated' ? t('signIn') : result.message}
        </p>
      ) : null}
    </form>
  );
}

function ConfirmVoucher({
  csrf,
  voucherId,
  price,
}: {
  readonly csrf: string;
  readonly voucherId: string;
  readonly price: string;
}): React.JSX.Element {
  const t = useTranslations('vouchers.buy');
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>(undefined);
  const [confirming, startConfirming] = useTransition();

  return (
    <div className="flex flex-col gap-3">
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
        className="self-start"
        data-testid="voucher-pay"
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const outcome = await stripe.confirmPayment({
                elements,
                redirect: 'if_required',
                // Only used when a bank's challenge must redirect; the page it lands on
                // lists the person's vouchers and asks about any still pending.
                confirmParams: { return_url: `${globalThis.location.origin}${MY_VOUCHERS_PATH}` },
              });
              if (outcome.error !== undefined) {
                // Stripe's own message names the real reason (declined, expired…).
                setError(outcome.error.message ?? t('payFailed'));
                return;
              }
              const form = new FormData();
              form.set(CSRF_FIELD, csrf);
              form.set('voucherId', voucherId);
              // The vouchers page asks again about a pending one, so a failure here strands nothing.
              await confirmVoucher(undefined, form);
              router.push(MY_VOUCHERS_PATH);
            } catch {
              setError(t('payFailed'));
            }
          });
        }}
      >
        {t('pay', { price })}
      </Button>
    </div>
  );
}
