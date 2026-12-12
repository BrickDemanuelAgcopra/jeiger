'use client';

/**
 * Pay the venue — TASK-241d (`EVT-22`, PRD §12 q1348, ADR-180 §5).
 *
 * Where the venue prices its courts, the organizer prepays units × hours × the
 * price before the invitations go (Send refuses until then). The figure and
 * how it is made are shown **before** the card; the card goes to Stripe's own
 * iframe; success here means Stripe took it, and the page re-reads the API,
 * which settles the payment and confirms a hold on the way.
 *
 * The `Idempotency-Key` is minted when the organizer commits and reused on a
 * retry; nothing about the payment can change between them.
 */

import { Elements, PaymentElement, useElements, useStripe } from '@stripe/react-stripe-js';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { startTransition, useActionState, useRef, useState, useTransition } from 'react';
import { Button, formatMoney } from '@jeiger/ui';
import { currencyDigits, type VenueFacilityPayment } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { payEventVenue } from '@/actions/event.actions';
import { EventFields } from '@/components/events/event-fields';
import { EventFormError } from '@/components/events/event-form-error';
import { VenueQrPayment } from '@/components/events/venue-qr-payment';
import { stripeFor } from '@/lib/client/stripe';

export interface VenuePaymentPanelProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly payment: VenueFacilityPayment;
  readonly locale: string;
  /** `undefined` on a deployment with no Stripe key; the panel then says so. */
  readonly publishableKey: string | undefined;
}

export function VenuePaymentPanel(props: VenuePaymentPanelProps): React.JSX.Element | null {
  const { csrf, eventId, payment, locale, publishableKey } = props;
  const t = useTranslations('events.venuePayment');
  const key = useRef<string | null>(null);
  const [result, dispatch, pending] = useActionState<
    ActionResult<VenueFacilityPayment> | undefined,
    FormData
  >(async (previous, form) => {
    key.current ??= crypto.randomUUID();
    form.set('idempotencyKey', key.current);
    return payEventVenue(previous, form);
  }, IDLE);

  const money = (minor: number): string => formatMoney(minor, payment.currency, locale);
  const hours = (payment.durationMin / 60).toLocaleString(locale, { maximumFractionDigits: 2 });

  if (payment.status === 'paid') {
    return (
      <p className="text-sm" data-testid="venue-payment-paid">
        {t('paid', { amount: money(payment.amountMinor) })}
        {payment.reference === undefined ? null : (
          <span className="block type-caption text-foreground-muted">
            {t('reference', { reference: payment.reference })}
          </span>
        )}
      </p>
    );
  }
  // TASK-282 (`EVT-26`): a venue paid by scanning its QR, confirmed by the venue.
  if (payment.rail === 'manual_qr') {
    return (
      <VenueQrPayment
        csrf={csrf}
        eventId={eventId}
        payment={payment}
        locale={locale}
        currencyDigits={currencyDigits(payment.currency)}
      />
    );
  }
  if (payment.status !== 'due') return null;

  const secret = result?.ok === true ? result.data.clientSecret : null;
  return (
    <section
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="venue-payment"
    >
      <h3 className="type-label">{t('heading')}</h3>
      <p className="text-sm" data-testid="venue-payment-amount">
        {payment.basis === 'quote'
          ? t('owedQuote', {
              amount: money(payment.amountMinor),
              total: money(payment.quoteTotalMinor ?? payment.amountMinor),
            })
          : payment.basis === 'player'
            ? t('owedPlayers', {
                amount: money(payment.amountMinor),
                units: payment.units,
                price: money(payment.unitPriceMinor),
              })
            : payment.basis === 'dynamic'
              ? t('owedDynamic', {
                  amount: money(payment.amountMinor),
                  units: payment.units,
                  hours,
                })
              : t('owed', {
                  amount: money(payment.amountMinor),
                  units: payment.units,
                  hours,
                  price: money(payment.unitPriceMinor),
                })}
      </p>
      {payment.lines === undefined || payment.lines.length === 0 ? null : (
        <ul className="flex flex-col gap-1 text-sm" data-testid="venue-payment-lines">
          {payment.lines.map((line) => (
            <li key={line.name}>
              {t(line.charge === 'per_person' ? 'linePerPerson' : 'line', {
                quantity: line.quantity,
                name: line.name,
                price: money(line.unitPriceMinor),
                amount: money(line.amountMinor),
              })}
            </li>
          ))}
        </ul>
      )}
      {payment.promo === undefined ? null : (
        <p className="text-sm" data-testid="venue-payment-promo">
          {t('promo', {
            code: payment.promo.code,
            discount: money(payment.promo.discountMinor),
          })}
        </p>
      )}
      {payment.reference === undefined ? null : (
        <p className="text-xs text-foreground-muted" data-testid="venue-payment-reference">
          {t('reference', { reference: payment.reference })}
        </p>
      )}
      <p className="text-xs text-foreground-muted">{t('why')}</p>
      <p className="text-xs text-foreground-muted" data-testid="venue-payment-policy">
        {payment.cancellationPolicy === 'final_resale'
          ? t('policyFinal')
          : payment.cancelCutoffHours === null || payment.cancelCutoffHours === undefined
            ? t('policyAlways')
            : t('policyCutoff', { hours: payment.cancelCutoffHours })}
      </p>
      {secret !== null && publishableKey !== undefined ? (
        <Elements stripe={stripeFor(publishableKey)} options={{ clientSecret: secret }}>
          <ConfirmCourts total={money(payment.amountMinor)} />
        </Elements>
      ) : (
        <form
          action={dispatch}
          onSubmit={(event) => {
            event.preventDefault();
            const data = new FormData(event.currentTarget);
            startTransition(() => dispatch(data));
          }}
          className="flex flex-col gap-2"
        >
          <EventFields csrf={csrf} eventId={eventId} />
          {publishableKey === undefined ? (
            <output className="block text-sm text-foreground-muted">{t('noStripe')}</output>
          ) : (
            <Button
              type="submit"
              loading={pending}
              className="self-start"
              data-testid="venue-payment-start"
            >
              {t('start', { amount: money(payment.amountMinor) })}
            </Button>
          )}
          <EventFormError result={result} />
        </form>
      )}
    </section>
  );
}

function ConfirmCourts({ total }: { readonly total: string }): React.JSX.Element {
  const t = useTranslations('events.venuePayment');
  const stripe = useStripe();
  const elements = useElements();
  const router = useRouter();
  const [error, setError] = useState<string | undefined>(undefined);
  const [received, setReceived] = useState(false);
  const [confirming, startConfirming] = useTransition();

  /*
   * Stripe took the card: say so, and let the page re-read until the API
   * reports the payment (its read asks Stripe itself). Drawing the same Pay
   * button again read as "nothing happened" (prod walk, 2026-11-22).
   */
  if (received) {
    return (
      <output className="block text-sm" data-testid="venue-payment-received">
        {t('received')}
      </output>
    );
  }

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
        data-testid="venue-payment-pay"
        onClick={() => {
          if (stripe === null || elements === null) return;
          setError(undefined);
          startConfirming(async () => {
            try {
              const outcome = await stripe.confirmPayment({
                elements,
                redirect: 'if_required',
                confirmParams: { return_url: globalThis.location.href },
              });
              if (outcome.error !== undefined) {
                setError(outcome.error.message ?? t('payFailed'));
                return;
              }
              setReceived(true);
              router.refresh();
              // A second look, for a read that landed before Stripe answered.
              setTimeout(() => router.refresh(), 3000);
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
