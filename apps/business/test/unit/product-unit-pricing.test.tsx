/**
 * The product editor's "Contains" and "Price per" boxes (TASK-293 · `BIZ-12`
 * B, PDD §8.15 B).
 *
 * Pins what the form sends and shows: "Price per" offers only the "Contains"
 * unit's family, a kilo measure proposes 1 kg, the preview is the sardines'
 * "₱24.19 / 100 g", an empty "Contains" sends `null`, and a refusal at
 * `unitPricing.base.unit` lands on the unit price box.
 */

import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { ProductUnitPricing } from '@jeiger/contracts';

import messages from '../../messages/en.json';
import {
  previewOf,
  ProductUnitPricingFields,
} from '@/components/products/product-unit-pricing-fields';
import {
  parseProductForm,
  parseUnitPricingFields,
  productControlsWithErrors,
  ProductWriteSchema,
} from '@/lib/product-form';

const SARDINES: ProductUnitPricing = {
  measure: { value: 155, unit: 'g' },
  base: { value: 100, unit: 'g' },
};

function draw(saved: ProductUnitPricing | null, priceText = '37.50', currencyText = 'PHP') {
  return render(
    <NextIntlClientProvider locale="en-PH" messages={messages}>
      <form data-testid="form">
        <ProductUnitPricingFields saved={saved} priceText={priceText} currencyText={currencyText} />
      </form>
    </NextIntlClientProvider>,
  );
}

const formData = (): FormData => new FormData(screen.getByTestId('form') as HTMLFormElement);

const fields = (entries: Record<string, string>): FormData => {
  const data = new FormData();
  for (const [name, value] of Object.entries(entries)) data.set(name, value);
  return data;
};

describe('parseUnitPricingFields', () => {
  it('reads "Contains" and "Price per" into the API’s unitPricing', () => {
    expect(
      parseUnitPricingFields(
        fields({
          unitMeasureValue: '155',
          unitMeasureUnit: 'g',
          unitBaseValue: '100',
          unitBaseUnit: 'g',
        }),
      ),
    ).toEqual(SARDINES);
  });

  it('sends null when "Contains" is empty, which removes the unit price', () => {
    const data = fields({ name: 'Sardines', unitMeasureValue: ' ', unitMeasureUnit: 'g' });
    expect(parseUnitPricingFields(data)).toBeNull();
    expect(ProductWriteSchema.parse(parseProductForm(data)).unitPricing).toBeNull();
  });

  it('takes the default base when "Price per" is empty', () => {
    expect(
      parseUnitPricingFields(
        fields({ unitMeasureValue: '1', unitMeasureUnit: 'kg', unitBaseValue: '' }),
      ),
    ).toEqual({ measure: { value: 1, unit: 'kg' }, base: { value: 1, unit: 'kg' } });
  });

  it('refuses a number that does not parse, and two families, at the unit price box', () => {
    for (const entries of [
      { unitMeasureValue: 'lots', unitMeasureUnit: 'g', unitBaseValue: '100', unitBaseUnit: 'g' },
      { unitMeasureValue: '155', unitMeasureUnit: 'g', unitBaseValue: '100', unitBaseUnit: 'ml' },
    ]) {
      const parsed = ProductWriteSchema.safeParse(
        parseProductForm(fields({ name: 'Sardines', ...entries })),
      );
      expect(parsed.success).toBe(false);
      const paths = (parsed.error?.issues ?? []).map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
        message: issue.message,
      }));
      expect(productControlsWithErrors(paths)).toEqual(['unitPricing']);
    }
  });

  it('names the API’s unit_family_mismatch on the unit price box', () => {
    expect(
      productControlsWithErrors([
        { path: 'unitPricing.base.unit', code: 'unit_family_mismatch', message: '' },
      ]),
    ).toEqual(['unitPricing']);
  });
});

describe('previewOf', () => {
  const boxes = {
    measureValue: '155',
    measureUnit: 'g' as const,
    baseValue: '100',
    baseUnit: 'g' as const,
    priceText: '37.50',
    currencyText: 'php',
  };

  it('is the sardines’ ₱24.19 / 100 g', () => {
    expect(previewOf(boxes, 'en-PH')).toBe('₱24.19 / 100 g');
  });

  it('is null without a currency, a price or a positive amount', () => {
    expect(previewOf({ ...boxes, currencyText: '' }, 'en-PH')).toBeNull();
    expect(previewOf({ ...boxes, priceText: '' }, 'en-PH')).toBeNull();
    expect(previewOf({ ...boxes, measureValue: '0' }, 'en-PH')).toBeNull();
  });
});

describe('ProductUnitPricingFields', () => {
  it('puts back what was saved and previews it', () => {
    draw(SARDINES);
    expect(parseUnitPricingFields(formData())).toEqual(SARDINES);
    expect(screen.getByText('Shown as ₱24.19 / 100 g')).toBeTruthy();
  });

  it('offers only the "Contains" family under "Price per", and proposes 1 kg for kg', async () => {
    draw(null, '120', 'PHP');
    const perUnit = screen.getByLabelText('Price per unit');
    expect([...perUnit.querySelectorAll('option')].map((option) => option.value)).toEqual([
      'mg',
      'g',
      'kg',
    ]);

    await userEvent.type(screen.getByLabelText('Contains'), '1');
    await userEvent.selectOptions(screen.getByLabelText('Contains unit'), 'kg');
    expect(parseUnitPricingFields(formData())).toEqual({
      measure: { value: 1, unit: 'kg' },
      base: { value: 1, unit: 'kg' },
    });
    expect(screen.getByText('Shown as ₱120.00 / kg')).toBeTruthy();

    await userEvent.selectOptions(screen.getByLabelText('Contains unit'), 'ml');
    expect(
      [...screen.getByLabelText('Price per unit').querySelectorAll('option')].map(
        (option) => option.value,
      ),
    ).toEqual(['ml', 'cl', 'l']);
    expect(parseUnitPricingFields(formData())).toEqual({
      measure: { value: 1, unit: 'ml' },
      base: { value: 100, unit: 'ml' },
    });
  });

  it('says there is no unit price while "Contains" is empty', () => {
    draw(null);
    expect(screen.getByText('No unit price.')).toBeTruthy();
    expect(parseUnitPricingFields(formData())).toBeNull();
  });
});
