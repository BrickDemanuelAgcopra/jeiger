'use client';

/**
 * Pay a cost-share share (P77 · TASK-077b · `CS-8`, `PAY-3`; ADR-085 §4).
 *
 * One component for the link and the app, as the invitation form is (P53):
 * `mode` picks the door — the link sends its token **in the form body**, the
 * app sends nothing but the session — and both land in `openSharePayment`.
 *
 * Two steps, the gift checkout's (P76): **Continue** opens (or reuses) the
 * PaymentIntent and answers its client secret — the `Idempotency-Key` minted
 * when the person commits and kept across a retry (P56) — then **Stripe
 * Elements** confirms in Stripe's own iframe with `redirect: 'if_required'`.
 * Success means Stripe took the card; the share is paid when the API hears so
 * on its webhook, which is why the page it lands on says "received" and reads
 * nothing. `loadStripe` runs once, lazily, and never without a key.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { useActionState, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, formatMoney } from '@jeiger/ui';
import type { PayIntentResult } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { IDLE, type ActionResult } from '@/actions/action-result';
import { openSharePayment } from '@/actions/settlement.actions';
import { CsrfField, FormError } from '@/components/forms/form-parts';

let stripePromise: Promise<Stripe | null> | undefined;

function stripeFor(publishableKey: string): Promise<Stripe | null> {
  stripePromise ??= loadStripe(publishableKey);
  return stripePromise;
}

/** Where a payer lands once Stripe has the card. Reads nothing, carries no token. */
export const PAID_PATH = { link: '/pay/done', app: '/settlements?paid=1' } as const;

export type PayMode = keyof typeof PAID_PATH;

export function PayShare({
  mode,
  chargeId,
  token,
  amount,
  currency,
  locale,
  csrf,
  publishableKey,
}: {
  readonly mode: PayMode;
  readonly chargeId: string;
  /** The link's token; `null` in the app. */
  readonly token: string | null;
  readonly amount: number;
  readonly currency: string;
  readonly locale: string;
  readonly csrf: string;
  /** `undefined` on a deployment with no Stripe key. */
  readonly publishableKey: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('settlements.pay');
  const router = useRouter();
  const key = useRef<string | null>(null);
  const total = formatMoney(amount, currency, locale);
  const [state, action, pending] = useActionState<
    ActionResult<PayIntentResult> | undefined,
    FormData
  >(async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    const outcome = await openSharePayment(previous, form);
    if (outcome.ok && outcome.data.status === 'succeeded') router.push(PAID_PATH[mode]);
    return outcome;
  }, IDLE);

  if (publishableKey === undefined) {
    return <output className="block type-body-sm text-foreground-muted">{t('unavailable')}</output>;
  }

  const clientSecret = state?.ok === true ? state.data.clientSecret : null;
  if (state?.ok === true && clientSecret !== null && state.data.status === 'requires_payment') {
    return (
      <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret }}>
        <ConfirmShare total={total} paidPath={PAID_PATH[mode]} />
      </Elements>
    );
  }
  if (state?.ok === true && state.data.status === 'processing') {
    return <output className="block type-body-sm">{t('processing')}</output>;
  }

  return (
    <form
      action={action}
      className={glassPanel('flex flex-col gap-3 p-5 sm:p-6')}
      data-testid="pay-share-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="mode" value={mode} />
      <input type="hidden" name="chargeId" value={chargeId} />
      {token === null ? null : <input type="hidden" name="token" value={token} />}
      {state?.ok === false ? (
        <FormError result={{ ...state, message: refusalCopy(t, state.code, state.message) }} />
      ) : null}
      <Button type="submit" loading={pending} data-testid="pay-share-continue">
        {t('continue', { total })}
      </Button>
    </form>
  );
}

/** The API's reason, worded; anything unknown keeps the API's own sentence. */
function refusalCopy(
  t: ReturnType<typeof useTranslations>,
  code: string | undefined,
  fallback: string,
): string {
  const known = ['already_paid', 'closed', 'not_payable_yet', 'payments_frozen', 'not_configured'];
  return code !== undefined && known.includes(code) ? t(`refused.${code}`) : fallback;
}

function ConfirmShare({
  total,
  paidPath,
}: {
  readonly total: string;
  readonly paidPath: string;
}): React.JSX.Element {
  const t = useTranslations('settlements.pay');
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
        data-testid="pay-share-confirm"
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const result = await stripe.confirmPayment({
                elements,
                redirect: 'if_required',
                confirmParams: { return_url: `${globalThis.location.origin}${paidPath}` },
              });
              if (result.error !== undefined) {
                // Stripe's own sentence names the real reason; the intent stays
                // open for another card (ADR-085 §4).
                setError(result.error.message ?? t('payFailed'));
                return;
              }
              router.push(paidPath);
            } catch {
              setError(t('payFailed'));
            }
          });
        }}
      >
        {t('pay', { total })}
      </Button>
    </div>
  );
}
