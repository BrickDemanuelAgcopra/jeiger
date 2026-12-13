'use client';

/**
 * A service's "Duration" and "Price type" (TASK-296 · `BIZ-12` E, PDD §8.15
 * E) — Reserve with Google's duration (EXACT or RANGE) and price
 * interpretation, drawn when the product type is a service.
 *
 * Duration is whole minutes with an optional "up to" (30–60 min); the price
 * type is Fixed, Starts at or Range, and Range asks for its maximum price. The
 * preview is `formatServiceTerms`, the line the product pages draw, over the
 * price and currency boxes as typed. Emptying Duration sends `null`
 * (`parseServiceTermsFields`); the API refuses to publish a service without one.
 */

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  PRODUCT_PRICE_TYPES,
  ProductServiceTermsSchema,
  formatServiceTerms,
  type ProductPriceType,
  type ProductServiceTerms,
  type ServiceTermsWords,
} from '@jeiger/contracts';
import { Input, Select } from '@jeiger/ui';

import { fromMinorUnits, parseServiceTermsFields, toMinorUnits } from '@/lib/product-form';

export function ProductServiceTermsFields({
  saved,
  priceText,
  currencyText,
  error,
}: {
  readonly saved: ProductServiceTerms | null;
  /** The price box as typed: the "from" price, or the bottom of a range. */
  readonly priceText: string;
  readonly currencyText: string;
  readonly error?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('products');
  const locale = useLocale();
  const [duration, setDuration] = useState(saved === null ? '' : String(saved.durationMinutes));
  const [durationMax, setDurationMax] = useState(
    saved?.durationMaxMinutes == null ? '' : String(saved.durationMaxMinutes),
  );
  const [priceType, setPriceType] = useState<ProductPriceType>(saved?.priceType ?? 'fixed');
  const [priceMax, setPriceMax] = useState(fromMinorUnits(saved?.priceMaxMinor ?? null));

  const words: ServiceTermsWords = {
    from: t('serviceFrom'),
    minutes: t('serviceMinutesShort'),
    hours: t('serviceHoursShort'),
  };
  const preview = serviceTermsPreview(
    { duration, durationMax, priceType, priceMax, priceText, currencyText },
    locale,
    words,
  );
  const describedBy = error === undefined ? undefined : 'product-serviceTerms-error';

  return (
    <fieldset className="space-y-3" aria-describedby={describedBy} data-testid="service-terms">
      <legend className="type-label">{t('service')}</legend>
      <p className="type-caption text-foreground-muted">{t('serviceHint')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <Input
          name="serviceDuration"
          label={t('serviceDuration')}
          hint={t('serviceDurationHint')}
          mono
          inputMode="numeric"
          value={duration}
          onChange={(event) => setDuration(event.target.value)}
        />
        <Input
          name="serviceDurationMax"
          label={t('serviceDurationMax')}
          hint={t('serviceDurationMaxHint')}
          mono
          inputMode="numeric"
          value={durationMax}
          onChange={(event) => setDurationMax(event.target.value)}
        />
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <Select
          name="servicePriceType"
          label={t('servicePriceType')}
          value={priceType}
          onChange={(value) =>
            setPriceType(
              (PRODUCT_PRICE_TYPES as readonly string[]).includes(value)
                ? (value as ProductPriceType)
                : 'fixed',
            )
          }
          options={PRODUCT_PRICE_TYPES.map((type) => ({
            value: type,
            label: t(`servicePriceTypes.${type}`),
          }))}
        />
        {priceType === 'range' ? (
          <Input
            name="servicePriceMax"
            label={t('servicePriceMax')}
            hint={t('servicePriceMaxHint')}
            mono
            inputMode="decimal"
            value={priceMax}
            onChange={(event) => setPriceMax(event.target.value)}
          />
        ) : null}
      </div>
      <output aria-live="polite" className="block text-sm text-foreground-muted">
        {duration.trim() === ''
          ? t('serviceNone')
          : preview === null
            ? t('serviceNeedsValues')
            : t('servicePreview', { line: preview })}
      </output>
      {error === undefined ? null : (
        <span id="product-serviceTerms-error" role="alert" className="type-caption text-danger">
          {error}
        </span>
      )}
    </fieldset>
  );
}

/** "45 min · from ₱250" from the boxes as typed, or null while something is missing. */
export function serviceTermsPreview(
  boxes: {
    readonly duration: string;
    readonly durationMax: string;
    readonly priceType: ProductPriceType;
    readonly priceMax: string;
    readonly priceText: string;
    readonly currencyText: string;
  },
  locale: string,
  words?: ServiceTermsWords,
): string | null {
  const currency = boxes.currencyText.trim().toUpperCase();
  if (!/^[A-Z]{3}$/u.test(currency)) return null;
  const form = new FormData();
  form.set('serviceDuration', boxes.duration);
  form.set('serviceDurationMax', boxes.durationMax);
  form.set('servicePriceType', boxes.priceType);
  if (boxes.priceType === 'range') form.set('servicePriceMax', boxes.priceMax);
  const parsed = ProductServiceTermsSchema.safeParse(parseServiceTermsFields(form));
  if (!parsed.success) return null;
  try {
    return formatServiceTerms(parsed.data, toMinorUnits(boxes.priceText), currency, locale, words);
  } catch {
    // A three-letter code `Intl` does not know.
    return null;
  }
}
