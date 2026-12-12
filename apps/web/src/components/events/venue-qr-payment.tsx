'use client';

/**
 * Pay the venue by QR — TASK-282 (`EVT-26`; PRD §12 q1494, owner 2026-12-12:
 * "pay via qrcode on gcash, paymaya, etc. and then upload the picture of the
 * payment receipt … so that the merchant is notified and thereby confirm").
 *
 * Draws the venue's QR Ph code, the account name and the exact amount; the
 * organizer pays in their own app, then sends the reference number, the amount
 * and a photo of the receipt. The photo is uploaded first against the payment
 * (`venue_payment` media), then the proof is sent. Once sent, the panel says it
 * is waiting for the venue until when; the venue's answer arrives by notice and
 * on this page. The reference is what the venue checks against its own history.
 */

import { startTransition, useActionState, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, formatMoney } from '@jeiger/ui';
import { minorToMajorString, type VenueFacilityPayment } from '@jeiger/contracts';

import { sendVenuePaymentProof } from '@/actions/event.actions';
import { IDLE } from '@/actions/action-result';
import { EventFields } from '@/components/events/event-fields';
import { EventFormError } from '@/components/events/event-form-error';
import { errorFor } from '@/components/forms/form-parts';
import { CSRF_HEADER } from '@/lib/csrf-field';
import { readCsrfCookie } from '@/lib/client/csrf-client';

export interface VenueQrPaymentProps {
  readonly csrf: string;
  readonly eventId: string;
  readonly payment: VenueFacilityPayment;
  readonly locale: string;
  readonly currencyDigits: number;
}

export function VenueQrPayment(props: VenueQrPaymentProps): React.JSX.Element | null {
  const { csrf, eventId, payment, locale, currencyDigits } = props;
  const t = useTranslations('events.venuePayment.qr');
  const manual = payment.manual;
  const key = useRef<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [result, dispatch, pending] = useActionState(sendVenuePaymentProof, IDLE);
  if (manual === undefined) return null;

  const money = (minor: number): string => formatMoney(minor, payment.currency, locale);
  const when = (iso: string): string =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );

  if (payment.status === 'void' && manual.outcome === 'not_received') {
    return (
      <p className="text-sm text-danger" data-testid="venue-qr-not-received">
        {t('notReceived')}
      </p>
    );
  }
  if (payment.status !== 'due') return null;

  const submit = async (form: HTMLFormElement): Promise<void> => {
    setUploadError(null);
    const file = (form.elements.namedItem('receipt') as HTMLInputElement | null)?.files?.[0];
    if (file === undefined) {
      setUploadError(t('receiptMissing'));
      return;
    }
    setUploading(true);
    let mediaId: string | undefined;
    try {
      const upload = new FormData();
      upload.set('file', file);
      upload.set('ownerType', 'venue_payment');
      upload.set('ownerId', payment.id);
      const response = await fetch('/api/media', {
        method: 'POST',
        body: upload,
        headers: { [CSRF_HEADER]: readCsrfCookie() },
      });
      const body = (await response.json()) as { id?: string };
      mediaId = response.ok ? body.id : undefined;
    } catch {
      mediaId = undefined;
    }
    setUploading(false);
    if (mediaId === undefined) {
      setUploadError(t('uploadFailed'));
      return;
    }
    key.current ??= crypto.randomUUID();
    const data = new FormData(form);
    data.delete('receipt');
    data.set('receiptMediaId', mediaId);
    data.set('idempotencyKey', key.current);
    startTransition(() => dispatch(data));
  };

  return (
    <section className="flex flex-col gap-3 border-t border-border pt-4" data-testid="venue-qr">
      <h3 className="type-label">{t('heading')}</h3>
      <p className="text-sm" data-testid="venue-qr-amount">
        {t('owed', { amount: money(payment.amountMinor), wallet: t(`wallet.${manual.wallet}`) })}
      </p>
      {manual.qrUrl === null ? (
        <p className="text-sm text-foreground-muted">{t('noQr')}</p>
      ) : (
        // A signed, short-lived URL to the venue's own QR: next/image would cache it.
        // oxlint-disable-next-line nextjs/no-img-element
        <img
          src={manual.qrUrl}
          alt={t('qrAlt', { name: manual.accountName })}
          className="size-56 self-start rounded-md border border-border bg-white object-contain p-2"
          data-testid="venue-qr-code"
        />
      )}
      <p className="text-sm">
        {t('accountName')}: <strong>{manual.accountName}</strong>
      </p>
      {manual.instructions === null ? null : (
        <p className="text-sm whitespace-pre-line text-foreground-muted">{manual.instructions}</p>
      )}

      {manual.proof !== null ? (
        <div className="flex flex-col gap-1" data-testid="venue-qr-waiting">
          <p className="text-sm">
            {t('waiting', {
              reference: manual.proof.reference,
              amount: money(manual.proof.amountMinor),
              until: manual.confirmBy === null ? '' : when(manual.confirmBy),
            })}
          </p>
          <p className="type-caption text-foreground-muted">{t('waitingHint')}</p>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(event.currentTarget);
          }}
        >
          <EventFields csrf={csrf} eventId={eventId} />
          <p className="type-caption text-foreground-muted">{t('steps')}</p>
          <Input
            name="reference"
            label={t('reference')}
            hint={t('referenceHint')}
            required
            maxLength={40}
            error={errorFor(result, 'reference')}
          />
          <Input
            name="amount"
            label={t('amount', { currency: payment.currency })}
            inputMode="decimal"
            required
            defaultValue={minorToMajorString(payment.amountMinor, currencyDigits)}
            error={errorFor(result, 'amountMinor')}
          />
          <Input
            name="receipt"
            type="file"
            accept="image/*"
            label={t('receipt')}
            hint={t('receiptHint')}
            error={uploadError ?? errorFor(result, 'receiptMediaId')}
          />
          <Button
            type="submit"
            loading={uploading || pending}
            className="self-start"
            data-testid="venue-qr-send"
          >
            {t('send')}
          </Button>
          <EventFormError result={result} />
        </form>
      )}
    </section>
  );
}
