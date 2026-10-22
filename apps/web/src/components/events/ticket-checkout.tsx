'use client';

/**
 * Buy (`RSVP-4`; P86c · TASK-086c; feature map §14 row 5, Consumer column;
 * ADR-104).
 *
 * Three steps, because each needs the answer to the one before it:
 *
 * 1. **Choose.** A quantity per tier, bounded by what is left and by
 *    `maxPerOrder`. A sold-out tier is drawn and disabled rather than dropped:
 *    "Standard — sold out" is information and a missing row is not.
 * 2. **Price.** `POST …/tickets/quote` — which writes nothing and holds
 *    nothing, so a buyer may re-price as often as they like. A promo code that
 *    does not apply comes back as `promoRejection` on the quote and the buyer
 *    pays full price; refusing the whole basket over a typo would lose the sale
 *    (ADR-104 §4).
 * 3. **Pay.** `POST …/tickets/orders` takes the order, holds its places for
 *    `ticket.checkout_hold_minutes` and answers a Stripe client secret, which
 *    is confirmed in Stripe's own iframe. The card never touches this origin,
 *    and there is **no saved card**: the intent carries no Stripe customer
 *    (PRD §12 q649), so the buyer enters one each time.
 *
 * Success here means *Stripe* took the payment. The order becomes a place at
 * the event when the API hears so on its webhook — or when the wallet reads
 * it, which settles a pending payment on the way — which is why the buyer
 * lands on the wallet and not on a page claiming a ticket.
 *
 * **The `Idempotency-Key` is minted when the person commits** and reused if
 * they retry the same basket (P56): minted inside the action it would be the
 * same as having none, and a double-click would buy two sets of seats.
 *
 * Nothing here computes money. The unit price, the discount, the service fee
 * and the total are all on the quote.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { loadStripe, type Stripe } from '@stripe/stripe-js';
import { useActionState, useRef, useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button, Input, formatMoney } from '@jeiger/ui';
import type { TicketCheckoutResult, TicketQuote, TicketTier } from '@jeiger/contracts';

import type { ActionResult } from '@/actions/action-result';
import { buyTickets, quoteTickets } from '@/actions/ticket.actions';
import { EventFields } from '@/components/events/event-fields';
import { FormError } from '@/components/forms/form-parts';
import { useKeptForm } from '@/components/forms/kept-form';
import { isKnownRefusal } from '@/lib/refusal-copy';
import {
  TICKETS_BOUGHT_PATH,
  tierIsSoldOut,
  tierMaxQuantity,
  TICKET_REFUSALS,
} from '@/lib/ticket-view';

let stripePromise: Promise<Stripe | null> | undefined;

function stripeFor(publishableKey: string): Promise<Stripe | null> {
  stripePromise ??= loadStripe(publishableKey);
  return stripePromise;
}

export function TicketCheckout({
  csrf,
  eventId,
  tiers,
  locale,
  publishableKey,
  now,
}: {
  readonly csrf: string;
  readonly eventId: string;
  readonly tiers: readonly TicketTier[];
  readonly locale: string;
  /** `undefined` on a deployment with no Stripe key; the page then says so. */
  readonly publishableKey: string | undefined;
  /** The **server's** instant, so the early-bird line does not depend on a browser clock. */
  readonly now: number;
}): React.JSX.Element {
  const t = useTranslations('events.buy');
  const router = useRouter();
  /** One key per decision: kept across a retry, replaced when the basket changes. */
  const key = useRef<string | null>(null);

  const {
    result: quote,
    pending: quoting,
    formProps: quoteActionForm,
  } = useKeptForm(quoteTickets, { resetOnSuccess: true });
  const [order, orderAction, ordering] = useActionState<
    ActionResult<TicketCheckoutResult> | undefined,
    FormData
  >(async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    const outcome = await buyTickets(previous, form);
    if (outcome.ok && outcome.data.clientSecret === null) router.push(TICKETS_BOUGHT_PATH);
    return outcome;
  }, undefined);

  const priced = quote?.ok === true ? quote.data : null;
  const secret = order?.ok === true ? order.data.clientSecret : null;

  if (secret !== null && publishableKey !== undefined) {
    return (
      <div className="flex flex-col gap-4">
        {priced === null ? null : <QuoteSummary quote={priced} locale={locale} />}
        <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret: secret }}>
          <ConfirmPayment
            total={priced === null ? '' : formatMoney(priced.totalMinor, priced.currency, locale)}
          />
        </Elements>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {/*
       * One `<form>` with two submit buttons would make "price it" and "buy it"
       * the same act. They are two forms over the same fields instead, and the
       * fields live in the outer one: a quote that has gone stale between them
       * is caught under the lock, where a code that ran out *is* a refusal
       * because nobody may be charged more than the page showed them.
       */}
      <form {...quoteActionForm} className="flex flex-col gap-4">
        <EventFields csrf={csrf} eventId={eventId} />
        <ul className="flex flex-col gap-3">
          {tiers.map((tier) => (
            <TierRow
              key={tier.id}
              tier={tier}
              locale={locale}
              now={now}
              onChange={() => {
                key.current = null;
              }}
            />
          ))}
        </ul>
        <Input
          name="promoCode"
          label={t('promoLabel')}
          autoComplete="off"
          containerClassName="max-w-xs"
          data-testid="promo-code"
          onChange={() => {
            key.current = null;
          }}
        />
        <Button
          type="submit"
          variant="secondary"
          size="sm"
          loading={quoting}
          className="self-start"
          data-testid="ticket-quote"
        >
          {t('price')}
        </Button>
        <Refusal result={quote} />
      </form>

      {priced === null ? null : (
        <form action={orderAction} className="flex flex-col gap-4">
          <EventFields csrf={csrf} eventId={eventId} />
          {/*
           * The basket is sent again rather than carried in a hidden state the
           * page invented: the quote is a read, so the order is priced afresh
           * under the lock and this form says what it is buying.
           */}
          {priced.lines.map((line) => (
            <input
              key={line.tierId}
              type="hidden"
              name={`qty:${line.tierId}`}
              value={line.quantity}
            />
          ))}
          {priced.promoCode === null ? null : (
            <input type="hidden" name="promoCode" value={priced.promoCode} />
          )}
          <QuoteSummary quote={priced} locale={locale} />
          {publishableKey === undefined ? (
            <output className="block type-body-sm text-foreground-muted">{t('noPayments')}</output>
          ) : (
            <Button type="submit" loading={ordering} data-testid="ticket-buy">
              {t('buy', { total: formatMoney(priced.totalMinor, priced.currency, locale) })}
            </Button>
          )}
          <Refusal result={order} />
        </form>
      )}
    </div>
  );
}

function TierRow({
  tier,
  locale,
  now,
  onChange,
}: {
  readonly tier: TicketTier;
  readonly locale: string;
  readonly now: number;
  readonly onChange: () => void;
}): React.JSX.Element {
  const t = useTranslations('events.buy');
  const soldOut = tierIsSoldOut(tier);
  const max = tierMaxQuantity(tier);
  const earlyBirdLive =
    tier.earlyBirdPriceMinor !== null &&
    tier.earlyBirdUntil !== null &&
    Date.parse(tier.earlyBirdUntil) > now;
  const price = earlyBirdLive ? (tier.earlyBirdPriceMinor ?? tier.priceMinor) : tier.priceMinor;

  return (
    <li
      className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-border p-4"
      data-testid="tier-row"
    >
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium">{tier.name}</p>
        {tier.description === null ? null : (
          <p className="text-sm text-foreground-muted">{tier.description}</p>
        )}
        <p className="text-sm tabular-nums" data-testid="tier-price">
          {formatMoney(price, tier.currency, locale)}
          {earlyBirdLive && tier.earlyBirdUntil !== null
            ? ` · ${t('earlyBirdUntil', {
                when: new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
                  new Date(tier.earlyBirdUntil),
                ),
                after: formatMoney(tier.priceMinor, tier.currency, locale),
              })}`
            : ''}
        </p>
        {tier.remaining === null ? null : (
          <p className="text-xs text-foreground-muted" data-testid="tier-remaining">
            {soldOut ? t('soldOut') : t('remaining', { n: tier.remaining })}
          </p>
        )}
      </div>
      <Input
        name={`qty:${tier.id}`}
        type="number"
        min={0}
        max={max}
        defaultValue={0}
        disabled={soldOut}
        label={t('quantity')}
        containerClassName="max-w-28"
        onChange={onChange}
        data-testid="tier-quantity"
      />
    </li>
  );
}

function QuoteSummary({
  quote,
  locale,
}: {
  readonly quote: TicketQuote;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('events.buy');
  const money = (minor: number): string => formatMoney(minor, quote.currency, locale);

  return (
    <div className="flex flex-col gap-2">
      <dl
        className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1 text-sm"
        data-testid="ticket-quote-summary"
      >
        {quote.lines.map((line) => (
          <div key={line.tierId} className="contents">
            <dt>
              {line.tierName} × {line.quantity}
              {line.earlyBird ? ` · ${t('earlyBird')}` : ''}
            </dt>
            <dd className="text-right tabular-nums">{money(line.lineMinor)}</dd>
          </div>
        ))}
        {quote.discountMinor === 0 ? null : (
          <>
            <dt>{t('discount', { code: quote.promoCode ?? '' })}</dt>
            <dd className="text-right tabular-nums" data-testid="quote-discount">
              −{money(quote.discountMinor)}
            </dd>
          </>
        )}
        {/*
         * An exempt buyer's fee is not resolved at all rather than resolved to
         * zero (PRD §12 q651), so the line is left out rather than shown as
         * nothing — a "£0.00 service fee" is a fee somebody was charged.
         */}
        {quote.feeExempt ? null : (
          <>
            <dt>{t('serviceFee')}</dt>
            <dd className="text-right tabular-nums" data-testid="quote-fee">
              {money(quote.serviceFeeMinor)}
            </dd>
          </>
        )}
        <dt className="font-semibold">{t('total')}</dt>
        <dd className="text-right font-semibold tabular-nums" data-testid="quote-total">
          {money(quote.totalMinor)}
        </dd>
      </dl>
      {quote.promoRejection === null ? null : (
        <p className="text-sm text-foreground-muted" data-testid="promo-rejected">
          {t(`promoRejected.${quote.promoRejection}`)}
        </p>
      )}
      {quote.feeExempt ? (
        <p className="text-xs text-foreground-muted" data-testid="quote-exempt">
          {t('feeExempt')}
        </p>
      ) : null}
    </div>
  );
}

function ConfirmPayment({ total }: { readonly total: string }): React.JSX.Element {
  const t = useTranslations('events.buy');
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
        data-testid="ticket-pay"
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const result = await stripe.confirmPayment({
                elements,
                redirect: 'if_required',
                // Only used when a bank's challenge must redirect. The page it
                // lands on reads nothing from the query but the flag.
                confirmParams: {
                  return_url: `${globalThis.location.origin}${TICKETS_BOUGHT_PATH}`,
                },
              });
              if (result.error !== undefined) {
                // Stripe's own message names the real reason (declined, expired…).
                setError(result.error.message ?? t('payFailed'));
                return;
              }
              router.push(TICKETS_BOUGHT_PATH);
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

function Refusal<T>({
  result,
}: {
  readonly result: ActionResult<T> | undefined;
}): React.JSX.Element | null {
  const t = useTranslations('events.buy');
  if (result === undefined || result.ok) return null;
  if (!isKnownRefusal(TICKET_REFUSALS, result.code)) return <FormError result={result} />;
  return (
    <p role="alert" className="text-sm text-danger" data-testid="ticket-refusal">
      {t(`refused.${result.code ?? ''}`)}
    </p>
  );
}
