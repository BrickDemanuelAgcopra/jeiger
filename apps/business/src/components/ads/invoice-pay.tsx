'use client';

/**
 * Pay a failed advertising invoice by hand — the way out of `past_due`
 * (P93a; `AdInvoiceService.payByHand`).
 *
 * Drawn only for a `failed` invoice, which is the one status the service will
 * take here (`not_payable` otherwise). The key is minted when the person
 * presses Pay and reused on a retry of the same invoice (P56); the service
 * makes each attempt a new intent keyed by its own attempt number, so the key
 * guards the double-click and not the retry after a decline.
 */

import { useActionState, useRef, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, formatMoney } from '@jeiger/ui';
import type { AdInvoice } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { payAdInvoice, type InvoicePayment } from '@/actions/ads.actions';
import { AdsRefusal } from '@/components/ads/ads-parts';
import { ADS_OWNER_FIELD, type AdsOwner } from '@/lib/ads-owner';
import { StripeConfirm } from '@/components/ads/stripe-confirm';

export function InvoicePay({
  owner,
  invoice,
  csrfField,
  publishableKey,
  donePath,
  locale,
}: {
  /** Whose campaign or invoice: a listing's or an organization's (P101i). */
  readonly owner: AdsOwner;
  readonly invoice: Pick<AdInvoice, 'id' | 'amountMinor' | 'currency'>;
  readonly csrfField: React.ReactNode;
  readonly publishableKey: string | undefined;
  readonly donePath: string;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('ads');
  const key = useRef<string | null>(null);
  const [state, dispatch] = useActionState<ActionResult<InvoicePayment> | undefined, FormData>(
    payAdInvoice,
    IDLE,
  );
  const [pending, startPaying] = useTransition();
  const total = formatMoney(invoice.amountMinor, invoice.currency, locale);

  if (state?.ok === true && state.data.clientSecret !== null && publishableKey !== undefined) {
    return (
      <StripeConfirm
        publishableKey={publishableKey}
        clientSecret={state.data.clientSecret}
        label={t('billing.payTotal', { total })}
        donePath={donePath}
      />
    );
  }

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        key.current ??= crypto.randomUUID();
        data.set('idempotencyKey', key.current);
        startPaying(() => dispatch(data));
      }}
      className="flex flex-col gap-1"
    >
      {csrfField}
      <input type="hidden" name={ADS_OWNER_FIELD[owner.type]} value={owner.id} />
      <input type="hidden" name="invoiceId" value={invoice.id} />
      <div>
        <Button
          type="submit"
          size="sm"
          loading={pending}
          disabled={publishableKey === undefined}
          data-testid={`invoice-pay-${invoice.id}`}
        >
          {t('billing.pay')}
        </Button>
      </div>
      <AdsRefusal state={state} testId={`invoice-refusal-${invoice.id}`} />
    </form>
  );
}
