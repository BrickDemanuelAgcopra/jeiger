/**
 * The product editor's "Duration" and "Price type" (TASK-296 · `BIZ-12` E,
 * PDD §8.15 E).
 *
 * Pins what the form sends and shows: the saved terms come back, Range asks
 * its maximum and only a range sends one, an empty Duration sends `null`, the
 * preview is the line the product pages draw ("45 min · from ₱250"), a
 * refusal at `serviceTerms.*` lands on the service box, and a service type is
 * offered the booking words whatever its root.
 */

import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { Category, ProductServiceTerms } from '@jeiger/contracts';

import messages from '../../messages/en.json';
import {
  ProductServiceTermsFields,
  serviceTermsPreview,
} from '@/components/products/product-service-terms-fields';
import {
  parseProductForm,
  parseServiceTermsFields,
  productControlsWithErrors,
  ProductWriteSchema,
  stockVocabularyForCategory,
} from '@/lib/product-form';

const HAIRCUT: ProductServiceTerms = {
  durationMinutes: 45,
  durationMaxMinutes: null,
  priceType: 'starts_at',
  priceMaxMinor: null,
};

function draw(saved: ProductServiceTerms | null, priceText = '250', currencyText = 'PHP') {
  return render(
    <NextIntlClientProvider locale="en-PH" messages={messages}>
      <form data-testid="form">
        <ProductServiceTermsFields
          saved={saved}
          priceText={priceText}
          currencyText={currencyText}
        />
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

describe('parseServiceTermsFields', () => {
  it('reads a duration and a "starts at" price', () => {
    expect(
      parseServiceTermsFields(
        fields({ serviceDuration: '45', serviceDurationMax: '', servicePriceType: 'starts_at' }),
      ),
    ).toEqual(HAIRCUT);
  });

  it('reads a range’s maximum in minor units, and ignores it for any other type', () => {
    const range = { serviceDuration: '30', serviceDurationMax: '60', servicePriceMax: '800' };
    expect(parseServiceTermsFields(fields({ ...range, servicePriceType: 'range' }))).toEqual({
      durationMinutes: 30,
      durationMaxMinutes: 60,
      priceType: 'range',
      priceMaxMinor: 80_000,
    });
    expect(
      parseServiceTermsFields(fields({ ...range, servicePriceType: 'fixed' }))?.['priceMaxMinor'],
    ).toBeNull();
  });

  it('sends null when Duration is empty, which removes the terms', () => {
    const data = fields({ name: 'Haircut', serviceDuration: ' ', servicePriceType: 'fixed' });
    expect(parseServiceTermsFields(data)).toBeNull();
    expect(ProductWriteSchema.parse(parseProductForm(data)).serviceTerms).toBeNull();
  });

  it('refuses minutes that do not parse, and a range with no maximum, at the service box', () => {
    const cases: readonly Record<string, string>[] = [
      { serviceDuration: 'long', servicePriceType: 'fixed' },
      { serviceDuration: '45', servicePriceType: 'range', servicePriceMax: '' },
      { serviceDuration: '60', serviceDurationMax: '30', servicePriceType: 'fixed' },
    ];
    for (const entries of cases) {
      const parsed = ProductWriteSchema.safeParse(
        parseProductForm(fields({ name: 'Haircut', ...entries })),
      );
      expect(parsed.success).toBe(false);
      const paths = (parsed.error?.issues ?? []).map((issue) => ({
        path: issue.path.join('.'),
        code: issue.code,
        message: issue.message,
      }));
      expect(productControlsWithErrors(paths)).toEqual(['serviceTerms']);
    }
  });

  it('names the API’s refusals on the service box', () => {
    expect(
      productControlsWithErrors([
        { path: 'serviceTerms.priceMaxMinor', code: 'service_terms_invalid', message: '' },
      ]),
    ).toEqual(['serviceTerms']);
  });
});

describe('serviceTermsPreview', () => {
  const boxes = {
    duration: '45',
    durationMax: '',
    priceType: 'starts_at' as const,
    priceMax: '',
    priceText: '250',
    currencyText: 'php',
  };

  it('is the haircut’s "45 min · from ₱250"', () => {
    expect(serviceTermsPreview(boxes, 'en-PH')).toBe('45 min · from ₱250');
  });

  it('draws a range of minutes and of price', () => {
    expect(
      serviceTermsPreview(
        { ...boxes, duration: '30', durationMax: '60', priceType: 'range', priceMax: '800' },
        'en-PH',
        { from: 'from', minutes: 'min', hours: 'h' },
      ),
    ).toBe('30–60 min · ₱250–₱800');
  });

  it('is null without a currency or a whole number of minutes', () => {
    expect(serviceTermsPreview({ ...boxes, currencyText: '' }, 'en-PH')).toBeNull();
    expect(serviceTermsPreview({ ...boxes, duration: '2' }, 'en-PH')).toBeNull();
  });
});

describe('ProductServiceTermsFields', () => {
  it('puts back what was saved and previews it', () => {
    draw(HAIRCUT);
    expect(parseServiceTermsFields(formData())).toEqual(HAIRCUT);
    expect(screen.getByText('Shown as 45 min · from ₱250')).toBeTruthy();
  });

  it('asks a maximum price only for a range', async () => {
    draw(null, '300');
    expect(screen.queryByLabelText('Maximum price')).toBeNull();
    await userEvent.type(screen.getByLabelText('Duration (minutes)'), '90');
    await userEvent.selectOptions(screen.getByLabelText('Price type'), 'range');
    await userEvent.type(screen.getByLabelText('Maximum price'), '800');
    expect(parseServiceTermsFields(formData())).toEqual({
      durationMinutes: 90,
      durationMaxMinutes: null,
      priceType: 'range',
      priceMaxMinor: 80_000,
    });
    expect(screen.getByText('Shown as 1 h 30 min · ₱300–₱800')).toBeTruthy();
  });

  it('says how to see the line while Duration is empty', () => {
    draw(null);
    expect(screen.getByText('Enter a duration to see how this service is shown.')).toBeTruthy();
    expect(parseServiceTermsFields(formData())).toBeNull();
  });
});

const category = (id: string, slug: string, parentId: string | null): Category =>
  ({ id, slug, parentId, name: slug }) as Category;

describe('the stock words of a service', () => {
  const categories = [category('root', 'beauty-spas', null), category('kind', 'barbers', 'root')];

  it('books a service whatever its root, and keeps the root’s words for goods (q1491)', () => {
    expect(stockVocabularyForCategory(categories, 'kind', 'service')).toBe('booking');
    expect(stockVocabularyForCategory(categories, 'kind', 'goods')).toBe('goods');
    expect(stockVocabularyForCategory(categories, 'kind')).toBe('goods');
  });
});
