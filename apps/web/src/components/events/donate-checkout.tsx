'use client';

/**
 * Donate (`RSVP-5`; TASK-103c; feature map §14 row 6, Consumer column;
 * ADR-151).
 *
 * Two steps, because the second needs the first's answer:
 *
 * 1. **The gift.** An amount in the campaign's currency, read by
 *    `parseGiftAmount` on the server (no float, the currency's own decimals),
 *    and whether to stay off the donor list (q1036). A donor keeping their own
 *    open pledge has the amount filled with it, and the donation names the
 *    pledge (q1037).
 * 2. **The card.** `POST …/fundraising/donations` opens the payment and
 *    answers the donation — gift, the `donation_fee` on top (q1035) and the
 *    total — with a Stripe Elements client secret. The three figures are shown
 *    **before** the card is confirmed, so nobody is charged more than the page
 *    showed them; the card goes to Stripe's own iframe and never touches this
 *    origin, and no card is saved (a gift is one payment).
 *
 * Success here means *Stripe* took the payment. The gift counts when the API
 * hears so on its webhook — or when the event page reads the campaign, which
 * settles the donor's own open payments on the way — which is why the donor
 * lands on the event page and not on a page claiming the gift was counted.
 *
 * **The `Idempotency-Key` is minted when the person commits** and reused on a
 * retry of the same gift; changing the amount or the anonymity is a new
 * decision and a new key (P56).
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useRef, useState, useTransition } from 'react';
import { Button, Checkbox, Input, formatMoney } from '@jeiger/ui';
import type { Donation, DonationCheckoutResult } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { donate } from '@/actions/giving.actions';
import { GivingRefusal } from '@/components/events/fundraising-forms';
import { CsrfField, errorFor } from '@/components/forms/form-parts';
import { stripeFor } from '@/lib/client/stripe';
import { donatedHref } from '@/lib/giving-view';

export interface DonateCheckoutProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly currency: string;
  readonly locale: string;
  /** `undefined` on a deployment with no Stripe key; the page then says so. */
  readonly publishableKey: string | undefined;
  /** The donor's own open pledge, when they came to keep it. */
  readonly pledge: { readonly id: string; readonly amountText: string } | null;
}

export function DonateCheckout(props: DonateCheckoutProps): React.JSX.Element {
  const t = useTranslations('giving.donate');
  const router = useRouter();
  const key = useRef<string | null>(null);
  const [amount, setAmount] = useState(props.pledge?.amountText ?? '');
  const [anonymous, setAnonymous] = useState(false);
  const [result, dispatch, pending] = useActionState<
    ActionResult<DonationCheckoutResult> | undefined,
    FormData
  >(async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    const outcome = await donate(previous, form);
    if (outcome.ok && outcome.data.clientSecret === null) router.push(donatedHref(props.eventId));
    return outcome;
  }, IDLE);

  const secret = result?.ok === true ? result.data.clientSecret : null;
  if (result?.ok === true && secret !== null && props.publishableKey !== undefined) {
    return (
      <div className="flex flex-col gap-4">
        <DonationSummary donation={result.data.donation} locale={props.locale} />
        <Elements stripe={stripeFor(props.publishableKey)} options={{ clientSecret: secret }}>
          <ConfirmGift
            eventId={props.eventId}
            total={formatMoney(
              result.data.donation.totalMinor,
              result.data.donation.currency,
              props.locale,
            )}
          />
        </Elements>
      </div>
    );
  }

  const newDecision = (): void => {
    key.current = null;
  };

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startTransition(() => dispatch(data));
      }}
      className="flex flex-col gap-4"
      data-testid="donate-form"
    >
      <CsrfField token={props.csrf} />
      <input type="hidden" name="eventId" value={props.eventId} />
      <input type="hidden" name="currency" value={props.currency} />
      {props.pledge === null ? null : (
        <input type="hidden" name="pledgeId" value={props.pledge.id} />
      )}
      <Input
        name="amount"
        label={t('amount', { currency: props.currency })}
        inputMode="decimal"
        autoComplete="off"
        required
        value={amount}
        onChange={(event) => {
          setAmount(event.target.value);
          newDecision();
        }}
        error={errorFor(result, 'amount')}
        containerClassName="max-w-xs"
        data-testid="donate-amount"
      />
      <Checkbox
        name="anonymous"
        label={t('anonymous')}
        checked={anonymous}
        onCheckedChange={(value) => {
          setAnonymous(value === true);
          newDecision();
        }}
      />
      {props.publishableKey === undefined ? (
        <output className="block text-sm text-foreground-muted" data-testid="donate-no-stripe">
          {t('noStripe')}
        </output>
      ) : (
        <Button type="submit" loading={pending} className="self-start" data-testid="donate-next">
          {t('next')}
        </Button>
      )}
      <GivingRefusal result={result} />
    </form>
  );
}

function DonationSummary({
  donation,
  locale,
}: {
  readonly donation: Donation;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('giving.donate');
  const money = (minor: number): string => formatMoney(minor, donation.currency, locale);
  return (
    <div className="flex flex-col gap-2">
      <dl
        className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm"
        data-testid="donate-summary"
      >
        <dt>{t('gift')}</dt>
        <dd className="text-right tabular-nums">{money(donation.amountMinor)}</dd>
        {/*
         * An exempt donor's fee is not resolved at all (q651's rule), so a
         * nought fee is left out rather than shown — a "£0.00 service fee"
         * reads as a fee somebody was charged.
         */}
        {donation.feeMinor === 0 ? null : (
          <>
            <dt>{t('fee')}</dt>
            <dd className="text-right tabular-nums" data-testid="donate-fee">
              {money(donation.feeMinor)}
            </dd>
          </>
        )}
        <dt className="font-semibold">{t('total')}</dt>
        <dd className="text-right font-semibold tabular-nums" data-testid="donate-total">
          {money(donation.totalMinor)}
        </dd>
      </dl>
      {donation.feeMinor === 0 ? null : (
        <p className="text-xs text-foreground-muted">{t('feeNote')}</p>
      )}
    </div>
  );
}

function ConfirmGift({
  eventId,
  total,
}: {
  readonly eventId: string;
  readonly total: string;
}): React.JSX.Element {
  const t = useTranslations('giving.donate');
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
        data-testid="donate-pay"
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const outcome = await stripe.confirmPayment({
                elements,
                redirect: 'if_required',
                // Only used when a bank's challenge must redirect; the page it
                // lands on reads nothing from the query but the flag.
                confirmParams: {
                  return_url: `${globalThis.location.origin}${donatedHref(eventId)}`,
                },
              });
              if (outcome.error !== undefined) {
                // Stripe's own message names the real reason (declined, expired…).
                setError(outcome.error.message ?? t('payFailed'));
                return;
              }
              router.push(donatedHref(eventId));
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
