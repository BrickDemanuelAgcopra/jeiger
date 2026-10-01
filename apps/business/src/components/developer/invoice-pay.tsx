'use client';

/**
 * Pay a failed API invoice by hand — the way out of `past_due` (P93c;
 * `ApiInvoiceService.payByHand`), P93a's advertising invoice form over the
 * public API's route.
 *
 * Drawn only for a `failed` invoice, the one status the service takes
 * (`not_payable` otherwise). The key is minted when the person presses Pay
 * and reused on a retry of the same invoice (P56). The card itself is
 * confirmed in Stripe's iframe (`StripeConfirm`), never on this origin.
 */

import { useActionState, useRef, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, formatMoney } from '@jeiger/ui';
import type { ApiInvoice, ApiInvoicePayment } from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { payApiInvoice } from '@/actions/developer.actions';
import { StripeConfirm } from '@/components/ads/stripe-confirm';
import { DeveloperRefusal } from '@/components/developer/developer-parts';
import { DEVELOPER_OWNER_FIELD } from '@/lib/developer-form';
import type { DeveloperOwner } from '@/lib/developer-nav';

export function ApiInvoicePay({
  owner,
  invoice,
  csrfField,
  publishableKey,
  donePath,
  locale,
}: {
  /** A listing's portal or a Pro Network's (P100i). */
  readonly owner: DeveloperOwner;
  readonly invoice: Pick<ApiInvoice, 'id' | 'amountMinor' | 'currency'>;
  readonly csrfField: React.ReactNode;
  readonly publishableKey: string | undefined;
  readonly donePath: string;
  readonly locale: string;
}): React.JSX.Element {
  const t = useTranslations('developer.billing');
  const key = useRef<string | null>(null);
  const [state, dispatch] = useActionState<ActionResult<ApiInvoicePayment> | undefined, FormData>(
    payApiInvoice,
    IDLE,
  );
  const [pending, startPaying] = useTransition();
  const total = formatMoney(invoice.amountMinor, invoice.currency, locale);

  if (state?.ok === true && state.data.clientSecret !== null && publishableKey !== undefined) {
    return (
      <StripeConfirm
        publishableKey={publishableKey}
        clientSecret={state.data.clientSecret}
        label={t('payTotal', { total })}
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
      <input type="hidden" name={DEVELOPER_OWNER_FIELD[owner.type]} value={owner.id} />
      <input type="hidden" name="invoiceId" value={invoice.id} />
      <div>
        <Button
          type="submit"
          size="sm"
          loading={pending}
          disabled={publishableKey === undefined}
          data-testid={`api-invoice-pay-${invoice.id}`}
        >
          {t('pay')}
        </Button>
      </div>
      <DeveloperRefusal
        state={state}
        ownerType={owner.type}
        testId={`api-invoice-refusal-${invoice.id}`}
      />
    </form>
  );
}
