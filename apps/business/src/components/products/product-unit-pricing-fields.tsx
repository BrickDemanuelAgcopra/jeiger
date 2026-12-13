'use client';

/**
 * "Contains" and "Price per" — the unit price inputs (TASK-293 · `BIZ-12` B,
 * PDD §8.15 B), Google's `unit_pricing_measure` and
 * `unit_pricing_base_measure`.
 *
 * The "Price per" units are only those of the "Contains" unit's family, so a
 * form cannot send grams priced per millilitre; choosing a unit of another
 * family proposes that family's default (100 g, 100 ml, 1 ct, or 1 kg / 1 l).
 * The preview is `formatUnitPrice`, the function the product pages call, over
 * the price and currency boxes as typed. Emptying "Contains" removes the unit
 * price (`parseUnitPricingFields` sends `null`).
 */

import { useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import {
  PRODUCT_UNIT_TABLE,
  PRODUCT_UNITS,
  ProductUnitPricingSchema,
  defaultUnitBase,
  formatUnitPrice,
  productUnitsOf,
  type ProductUnit,
  type ProductUnitPricing,
} from '@jeiger/contracts';
import { Input, Select } from '@jeiger/ui';

import { toMinorUnits } from '@/lib/product-form';

export function ProductUnitPricingFields({
  saved,
  priceText,
  currencyText,
  error,
}: {
  readonly saved: ProductUnitPricing | null;
  /** The price box as typed, for the preview. */
  readonly priceText: string;
  readonly currencyText: string;
  readonly error?: string | undefined;
}): React.JSX.Element {
  const t = useTranslations('products');
  const locale = useLocale();
  const [measureValue, setMeasureValue] = useState(
    saved === null ? '' : String(saved.measure.value),
  );
  const [measureUnit, setMeasureUnit] = useState<ProductUnit>(saved?.measure.unit ?? 'g');
  const [baseValue, setBaseValue] = useState(
    String(saved?.base.value ?? defaultUnitBase('g').value),
  );
  const [baseUnit, setBaseUnit] = useState<ProductUnit>(saved?.base.unit ?? 'g');

  const chooseMeasureUnit = (value: string): void => {
    const unit = (PRODUCT_UNITS as readonly string[]).includes(value)
      ? (value as ProductUnit)
      : 'g';
    setMeasureUnit(unit);
    // Another family, or kg / l (sold by the kilo or the litre): propose its default.
    if (
      PRODUCT_UNIT_TABLE[unit].family !== PRODUCT_UNIT_TABLE[baseUnit].family ||
      unit === 'kg' ||
      unit === 'l'
    ) {
      const base = defaultUnitBase(unit);
      setBaseValue(String(base.value));
      setBaseUnit(base.unit);
    }
  };

  const unitLabel = (unit: ProductUnit): string => t(`units.${unit}`);
  const preview = previewOf(
    { measureValue, measureUnit, baseValue, baseUnit, priceText, currencyText },
    locale,
  );
  const describedBy = error === undefined ? undefined : 'product-unitPricing-error';

  return (
    <fieldset className="space-y-3" aria-describedby={describedBy}>
      <legend className="type-label">{t('unitPrice')}</legend>
      <p className="type-caption text-foreground-muted">{t('unitPriceHint')}</p>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <Input
            name="unitMeasureValue"
            label={t('unitContains')}
            mono
            inputMode="decimal"
            value={measureValue}
            onChange={(event) => setMeasureValue(event.target.value)}
          />
          <Select
            name="unitMeasureUnit"
            aria-label={t('unitContainsUnit')}
            value={measureUnit}
            onChange={chooseMeasureUnit}
            options={PRODUCT_UNITS.map((unit) => ({ value: unit, label: unitLabel(unit) }))}
          />
        </div>
        <div className="grid grid-cols-[1fr_auto] items-end gap-2">
          <Input
            name="unitBaseValue"
            label={t('unitPricePer')}
            mono
            inputMode="decimal"
            value={baseValue}
            onChange={(event) => setBaseValue(event.target.value)}
          />
          <Select
            name="unitBaseUnit"
            aria-label={t('unitPricePerUnit')}
            value={baseUnit}
            onChange={(value) => setBaseUnit(value as ProductUnit)}
            options={productUnitsOf(PRODUCT_UNIT_TABLE[measureUnit].family).map((unit) => ({
              value: unit,
              label: unitLabel(unit),
            }))}
          />
        </div>
      </div>
      <output aria-live="polite" className="block text-sm text-foreground-muted">
        {measureValue.trim() === ''
          ? t('unitPriceNone')
          : preview === null
            ? t('unitPriceNeedsPrice')
            : t('unitPricePreview', { price: preview })}
      </output>
      {error === undefined ? null : (
        <span id="product-unitPricing-error" role="alert" className="type-caption text-danger">
          {error}
        </span>
      )}
    </fieldset>
  );
}

/** "₱24.19 / 100 g" from the boxes as typed, or null while something is missing. */
export function previewOf(
  boxes: {
    readonly measureValue: string;
    readonly measureUnit: ProductUnit;
    readonly baseValue: string;
    readonly baseUnit: ProductUnit;
    readonly priceText: string;
    readonly currencyText: string;
  },
  locale: string,
): string | null {
  const { measureValue, measureUnit, baseValue, baseUnit, priceText, currencyText } = boxes;
  const currency = currencyText.trim().toUpperCase();
  if (!/^[A-Z]{3}$/u.test(currency)) return null;
  const parsed = ProductUnitPricingSchema.safeParse({
    measure: { value: Number(measureValue.replace(/,/gu, '')), unit: measureUnit },
    base: { value: Number(baseValue.replace(/,/gu, '')), unit: baseUnit },
  });
  if (!parsed.success) return null;
  try {
    return formatUnitPrice(toMinorUnits(priceText), currency, parsed.data, locale);
  } catch {
    // A three-letter code `Intl` does not know.
    return null;
  }
}
