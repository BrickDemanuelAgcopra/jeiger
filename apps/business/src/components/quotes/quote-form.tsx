'use client';

/**
 * Send or revise a quote (P93b · feature map §21 row 2: "quote amount,
 * availability, message").
 *
 * The four price types are the contracts' `SERVICE_QUOTE_PRICE_TYPES`, and the
 * form draws only the boxes a type takes — an on-site quote has no amount, a
 * range has a maximum and nothing else does — because those are
 * `ServiceQuoteWriteSchema`'s refinements and a box the write would refuse is a
 * box nobody should fill in.
 *
 * Dispatched from `onSubmit` inside a transition (P88e): a refused quote keeps
 * every word somebody typed, where a `<form action>` would reset them.
 */

import { useActionState, useId, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Button, Input, Select } from '@jeiger/ui';
import {
  SERVICE_QUOTE_PRICE_TYPES,
  type ServiceQuote,
  type ServiceQuotePriceType,
} from '@jeiger/contracts';

import { IDLE, type ActionResult } from '@/actions/action-result';
import { sendQuote } from '@/actions/quotes.actions';
import { errorAt, FieldAlert, QuotesRefusal, TEXTAREA } from '@/components/quotes/quotes-parts';
import { fromMinor, QUOTE_FIELDS as F } from '@/lib/quotes-form';

export function QuoteForm({
  businessId,
  leadId,
  standing,
  budgetCurrency,
  csrfField,
}: {
  readonly businessId: string;
  readonly leadId: string;
  /** The quote that stands now, which a revision replaces. */
  readonly standing: ServiceQuote | null;
  /** The consumer's budget currency, the natural default for a first quote. */
  readonly budgetCurrency: string | null;
  readonly csrfField: React.ReactNode;
}): React.JSX.Element {
  const t = useTranslations('quotes');
  const ids = useId();
  const [state, dispatch] = useActionState<ActionResult<never> | undefined, FormData>(
    sendQuote,
    IDLE,
  );
  const [pending, startSending] = useTransition();
  const [priceType, setPriceType] = useState<ServiceQuotePriceType>(standing?.priceType ?? 'fixed');
  const currency = standing?.currency ?? budgetCurrency ?? '';
  const priced = priceType !== 'on_site';

  return (
    <form
      action={dispatch}
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        startSending(() => dispatch(data));
      }}
      className="flex flex-col gap-4"
      data-testid="quote-form"
      noValidate
    >
      {csrfField}
      <input type="hidden" name="businessId" value={businessId} />
      <input type="hidden" name="leadId" value={leadId} />

      <Select
        name={F.priceType}
        label={t('quote.priceType')}
        value={priceType}
        onChange={(value) => setPriceType(value as ServiceQuotePriceType)}
        options={SERVICE_QUOTE_PRICE_TYPES.map((value) => ({
          value,
          label: t(`priceTypes.${value}`),
        }))}
        data-testid="quote-price-type"
      />

      {priced ? (
        <div className="grid gap-4 sm:grid-cols-3">
          <Input
            name={F.amount}
            label={priceType === 'range' ? t('quote.from') : t('quote.amount')}
            inputMode="decimal"
            defaultValue={fromMinor(standing?.amountMinor ?? null, standing?.currency ?? null)}
            error={errorAt(state, F.amount)}
            mono
            data-testid="quote-amount"
          />
          {priceType === 'range' ? (
            <Input
              name={F.maxAmount}
              label={t('quote.to')}
              inputMode="decimal"
              defaultValue={fromMinor(standing?.maxAmountMinor ?? null, standing?.currency ?? null)}
              error={errorAt(state, F.maxAmount)}
              mono
              data-testid="quote-max-amount"
            />
          ) : null}
          <Input
            name={F.currency}
            label={t('quote.currency')}
            hint={t('quote.currencyHint')}
            defaultValue={currency}
            maxLength={3}
            autoCapitalize="characters"
            error={errorAt(state, F.currency)}
            mono
            data-testid="quote-currency"
          />
        </div>
      ) : (
        <p className="text-sm text-foreground-muted">{t('quote.onSiteHint')}</p>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          type="date"
          name={F.earliestStart}
          label={t('quote.earliestStart')}
          defaultValue={standing?.earliestStart ?? ''}
          error={errorAt(state, F.earliestStart)}
          data-testid="quote-earliest-start"
        />
        <Input
          name={F.availabilityNote}
          label={t('quote.availabilityNote')}
          defaultValue={standing?.availabilityNote ?? ''}
          maxLength={500}
          error={errorAt(state, F.availabilityNote)}
          data-testid="quote-availability"
        />
      </div>

      <div className="flex flex-col gap-1.5">
        <label htmlFor={`${ids}-message`} className="text-sm font-medium">
          {t('quote.message')}
        </label>
        <textarea
          id={`${ids}-message`}
          name={F.message}
          rows={4}
          maxLength={2000}
          required
          defaultValue={standing?.message ?? ''}
          aria-invalid={errorAt(state, F.message) === undefined ? undefined : true}
          className={TEXTAREA}
          data-testid="quote-message"
        />
        <FieldAlert message={errorAt(state, F.message)} />
      </div>

      <QuotesRefusal state={state} testId="quote-refusal" />
      <div>
        <Button type="submit" loading={pending} data-testid="quote-send">
          {standing === null ? t('quote.send') : t('quote.revise')}
        </Button>
      </div>
    </form>
  );
}
