'use client';

/**
 * A booking's QR payment, as the venue sees it — TASK-282 (`EVT-26`; PRD §12
 * q1494). The organizer paid the venue's QR and sent the reference, the amount
 * and a receipt photo; the team checks its **own** GCash, Maya or bank history
 * (a receipt picture can be edited) and answers once: Received confirms the
 * booking, Not received releases it.
 */

import { useActionState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, formatMoney } from '@jeiger/ui';
import type { VenueBookingPaymentForVenue } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { decideVenuePaymentAction } from '@/actions/venue.actions';
import { FormMessage } from '@/components/form-message';

export function VenuePaymentProof({
  businessId,
  bookingId,
  payment,
  locale,
  timezone,
  csrfField,
}: {
  readonly businessId: string;
  readonly bookingId: string;
  readonly payment: VenueBookingPaymentForVenue;
  readonly locale: string;
  readonly timezone: string;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('bookings.qrPayment');
  const [state, action, pending] = useActionState<ActionResult<null> | undefined, FormData>(
    decideVenuePaymentAction,
    IDLE,
  );
  const money = (minor: number): string => formatMoney(minor, payment.currency, locale);
  const when = (iso: string): string =>
    new Intl.DateTimeFormat(locale, {
      timeZone: timezone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));

  if (payment.rail !== 'manual_qr') {
    return (
      <p className="text-sm">
        {t(`card.${payment.status}`, { amount: money(payment.amountMinor) })}
      </p>
    );
  }
  const { proof } = payment;
  return (
    <div className="flex flex-col gap-3" data-testid="venue-payment-proof">
      <p className="text-sm">{t('owed', { amount: money(payment.amountMinor) })}</p>
      {proof === null ? (
        <p className="text-sm text-foreground-muted">
          {payment.status === 'due' ? t('noProof', { until: when(payment.dueAt) }) : t('lapsed')}
        </p>
      ) : (
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-foreground-muted">{t('reference')}</dt>
          <dd className="font-mono" data-testid="venue-payment-reference">
            {proof.reference}
          </dd>
          <dt className="text-foreground-muted">{t('amount')}</dt>
          <dd>{money(proof.amountMinor)}</dd>
          <dt className="text-foreground-muted">{t('sent')}</dt>
          <dd>{when(proof.submittedAt)}</dd>
          <dt className="text-foreground-muted">{t('receipt')}</dt>
          <dd>
            {proof.receiptUrl === null ? (
              t('receiptMissing')
            ) : (
              <a
                href={proof.receiptUrl}
                target="_blank"
                rel="noreferrer noopener"
                className="font-semibold underline underline-offset-4"
              >
                {t('receiptOpen')}
              </a>
            )}
          </dd>
        </dl>
      )}
      {payment.outcome === 'received' ? (
        <p className="text-sm text-success" data-testid="venue-payment-decided">
          {t('received')}
        </p>
      ) : payment.outcome === 'not_received' ? (
        <p className="text-sm text-danger" data-testid="venue-payment-decided">
          {t('notReceived')}
        </p>
      ) : proof !== null && payment.status === 'due' ? (
        <form action={action} className="flex flex-col gap-3">
          {csrfField}
          <input type="hidden" name="businessId" value={businessId} />
          <input type="hidden" name="bookingId" value={bookingId} />
          <p className="text-sm font-medium">
            {t('check', { until: payment.confirmBy === null ? '' : when(payment.confirmBy) })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" name="outcome" value="received" loading={pending}>
              {t('markReceived')}
            </Button>
            <Button
              type="submit"
              name="outcome"
              value="not_received"
              variant="outline"
              loading={pending}
            >
              {t('markNotReceived')}
            </Button>
          </div>
          <FormMessage state={state} />
        </form>
      ) : null}
    </div>
  );
}
