'use client';

/**
 * The "Gift this" checkout (P76 · TASK-076b · `HOME-5`, `COL-2`; ADR-084).
 *
 * Two steps, because the second needs an answer from the first:
 *
 * 1. **Who it is for** — an email address or a phone number, or, arriving from
 *    a shared Wishlist, the list's owner (who is never named to the sender
 *    beyond what the list already shows). Submitting is `sendGift`, which
 *    records the gift and its charge and answers the Stripe client secret.
 *    The `Idempotency-Key` is minted **when the person commits** and reused if
 *    they retry the same recipient (P56), so a double-click is one gift.
 * 2. **Pay** — Stripe Elements in Stripe's own iframe, confirmed with
 *    `redirect: 'if_required'` (the business dashboard's card form, P33). The
 *    card never touches this origin. Success here means *Stripe* took the
 *    payment; the gift becomes real when the API hears so on its webhook, which
 *    is why the page it lands on says "on its way" rather than showing a code.
 *
 * `loadStripe` is called once per page load, lazily, so a deployment with no
 * publishable key never loads Stripe.js at all.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input, formatMoney } from '@jeiger/ui';
import type { GiftPurchaseResult, GiftQuote } from '@jeiger/contracts';

import { glassPanel } from '@/lib/glass';
import { sendGift } from '@/actions/gift.actions';
import { CsrfField, FormError, errorFor } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';

let stripePromise: Promise<Stripe | null> | undefined;

function stripeFor(publishableKey: string): Promise<Stripe | null> {
  stripePromise ??= loadStripe(publishableKey);
  return stripePromise;
}

/** Where a gift from a shared Wishlist is going; the owner is the recipient. */
export interface WishlistTarget {
  readonly collectionId: string;
  readonly itemId: string;
}

type ContactKind = 'email' | 'phone';

/** Where the person lands once Stripe has taken the payment. */
export const GIFT_SENT_PATH = '/gifts/sent?sent=1';

export function GiftCheckout({
  csrf,
  quote,
  locale,
  publishableKey,
  wishlist,
}: {
  readonly csrf: string;
  readonly quote: GiftQuote;
  readonly locale: string;
  /** `undefined` on a deployment with no Stripe key. */
  readonly publishableKey: string | undefined;
  readonly wishlist: WishlistTarget | null;
}): React.JSX.Element {
  const t = useTranslations('gifts.checkout');
  const router = useRouter();
  const [kind, setKind] = useState<ContactKind>('email');
  /** One key per decision: kept across a retry of the same recipient, replaced when it changes. */
  const key = useRef<string | null>(null);
  // A kept form (TASK-146): a refusal — `payments_unavailable` above all, which
  // asks them to come back later — must not empty the address they typed.
  const {
    result: state,
    pending,
    formProps,
  } = useKeptForm<GiftPurchaseResult>(async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    const outcome = await sendGift(previous, form);
    if (outcome.ok && outcome.data.status === 'succeeded') router.push(GIFT_SENT_PATH);
    return outcome;
  });

  if (publishableKey === undefined) {
    return <output className="block type-body-sm text-foreground-muted">{t('unavailable')}</output>;
  }

  const money = (minor: number): string => formatMoney(minor, quote.currency, locale);
  const summary = (
    <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm" data-testid="gift-summary">
      <dt>
        {quote.variantLabel == null
          ? quote.productName
          : `${quote.productName} · ${quote.variantLabel}`}
      </dt>
      <dd className="text-right tabular-nums">{money(quote.price)}</dd>
      <dt>{t('fee')}</dt>
      <dd className="text-right tabular-nums">{money(quote.giftFee)}</dd>
      <dt className="font-semibold">{t('total')}</dt>
      <dd className="text-right font-semibold tabular-nums">{money(quote.total)}</dd>
    </dl>
  );

  const clientSecret = state?.ok === true ? state.data.clientSecret : null;
  if (state?.ok === true && clientSecret !== null && state.data.status !== 'succeeded') {
    return (
      <div className="flex flex-col gap-4">
        {summary}
        <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret }}>
          <ConfirmPayment total={money(quote.total)} />
        </Elements>
      </div>
    );
  }

  return (
    <form
      {...formProps}
      className={glassPanel('flex flex-col gap-4 p-5 sm:p-6')}
      data-testid="gift-recipient-form"
    >
      <CsrfField token={csrf} />
      <input type="hidden" name="productId" value={quote.productId} />
      {quote.variantId == null ? null : (
        <input type="hidden" name="variantId" value={quote.variantId} />
      )}
      {summary}
      <p className="type-body-sm text-foreground-muted">
        {t('expires', { days: quote.expiresInDays, business: quote.businessName })}
      </p>

      {wishlist === null ? (
        <>
          <fieldset className="flex flex-col gap-2">
            <legend className="type-label mb-1">{t('sendBy')}</legend>
            {(['email', 'phone'] as const).map((option) => (
              <label key={option} className="flex items-center gap-2 text-sm">
                <input
                  type="radio"
                  name="recipientKind"
                  value={option}
                  checked={kind === option}
                  onChange={() => {
                    setKind(option);
                    key.current = null;
                  }}
                />
                {t(option)}
              </label>
            ))}
          </fieldset>
          {kind === 'email' ? (
            <Input
              name="email"
              type="email"
              autoComplete="off"
              label={t('emailLabel')}
              required
              onChange={() => {
                key.current = null;
              }}
              error={errorFor(state, 'recipient.email')}
            />
          ) : (
            <Input
              name="phone"
              type="tel"
              autoComplete="off"
              label={t('phoneLabel')}
              hint={t('phoneHint')}
              required
              onChange={() => {
                key.current = null;
              }}
              error={errorFor(state, 'recipient.phone')}
            />
          )}
        </>
      ) : (
        <>
          <input type="hidden" name="recipientKind" value="wishlist" />
          <input type="hidden" name="collectionId" value={wishlist.collectionId} />
          <input type="hidden" name="itemId" value={wishlist.itemId} />
          <p className="type-body-sm">{t('toWishlistOwner')}</p>
        </>
      )}

      {state?.ok === false ? (
        <FormError result={{ ...state, message: refusalCopy(t, state.code, state.message) }} />
      ) : null}
      <Button type="submit" loading={pending} data-testid="gift-continue">
        {t('continue', { total: money(quote.total) })}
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
  const known = [
    'limit_reached',
    'business_not_payable',
    'not_priced',
    'out_of_stock',
    'recipient_not_found',
    'self_gift',
    'card_declined',
    'payments_unavailable',
    'plan',
    'flag',
    'geo',
    'mode',
  ];
  return code !== undefined && known.includes(code) ? t(`refused.${code}`) : fallback;
}

function ConfirmPayment({ total }: { readonly total: string }): React.JSX.Element {
  const t = useTranslations('gifts.checkout');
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
        data-testid="gift-pay"
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const result = await stripe.confirmPayment({
                elements,
                redirect: 'if_required',
                // Used only when a bank's challenge must redirect; the page it
                // lands on reads nothing from the query but the flag.
                confirmParams: { return_url: `${globalThis.location.origin}${GIFT_SENT_PATH}` },
              });
              if (result.error !== undefined) {
                // Stripe's own message names the real reason (declined, expired…).
                setError(result.error.message ?? t('payFailed'));
                return;
              }
              router.push(GIFT_SENT_PATH);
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
