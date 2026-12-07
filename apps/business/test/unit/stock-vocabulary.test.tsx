/**
 * The stock box follows the category (TASK-275 · `BIZ-3`, q1491): a court is
 * Open or Fully booked, anything else In stock or Out of stock, and a saved
 * status opens as its meaning in the category's words.
 */

import { fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it, vi } from 'vitest';
import type { Category } from '@jeiger/contracts';

import messages from '../../messages/en.json';
import { ProductEditor } from '@/components/products/product-editor';
import { stockStatusChoices, stockVocabularyForCategory } from '@/lib/product-form';
import type { ProductView } from '@/lib/server/products';

vi.mock('@/actions/product.actions', () => ({
  createProductAction: vi.fn(),
  saveProductAction: vi.fn(),
  saveProductImagesAction: vi.fn(),
}));

// The editor opens the new product after a create with photos (TASK-276); one
// router object for the file.
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

let next = 0;
function row(overrides: Partial<Category> & Pick<Category, 'slug' | 'name'>): Category {
  next += 1;
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    kind: 'product',
    parentId: null,
    icon: null,
    imageUrl: null,
    synonyms: [],
    seo: {},
    status: 'active',
    position: 0,
    createdAt: '2026-12-06T00:00:00.000Z',
    updatedAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

const active = row({ slug: 'sports-recreation', name: 'Active Life' });
const bowling = row({ slug: 'bowling-alleys', name: 'Bowling Alleys', parentId: active.id });
const food = row({ slug: 'food-drink', name: 'Food', position: 1 });
const honey = row({ slug: 'honey', name: 'Honey', parentId: food.id });
const categories = [active, bowling, food, honey];

describe('stockVocabularyForCategory', () => {
  it('reads the root of the chosen kind', () => {
    expect(stockVocabularyForCategory(categories, bowling.id)).toBe('booking');
    expect(stockVocabularyForCategory(categories, honey.id)).toBe('goods');
    expect(stockVocabularyForCategory(categories, null)).toBe('goods');
    expect(stockVocabularyForCategory(categories, '')).toBe('goods');
  });

  it('opens a court saved "in_stock" as Open', () => {
    expect(stockStatusChoices('booking', 'in_stock').selected).toBe('open');
    expect(stockStatusChoices('goods', null).selected).toBe('in_stock');
  });
});

describe('ProductEditor stock box', () => {
  const product = {
    id: '00000000-0000-4000-8000-0000000000aa',
    name: 'Lane 1',
    description: null,
    priceMinor: null,
    currency: 'USD',
    categoryId: bowling.id,
    tags: [],
    stockStatus: 'in_stock',
    url: null,
  } as unknown as ProductView;

  function renderEditor(): void {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <ProductEditor
          businessId="00000000-0000-4000-8000-0000000000bb"
          product={product}
          categories={categories}
          csrfField={null}
        />
      </NextIntlClientProvider>,
    );
  }

  it('offers the booking words for a bowling alley, and goods words after moving it', () => {
    renderEditor();
    const availability = screen.getByLabelText(messages.products.availability, {
      exact: true,
    }) as HTMLSelectElement;
    expect(availability.value).toBe('open');
    expect([...availability.options].map((option) => option.textContent)).toContain('Fully booked');

    fireEvent.change(screen.getByLabelText(messages.products.category, { exact: true }), {
      target: { value: honey.id },
    });
    const stock = screen.getByLabelText(messages.products.stock, {
      exact: true,
    }) as HTMLSelectElement;
    expect(stock.value).toBe('in_stock');
    expect([...stock.options].map((option) => option.value)).not.toContain('fully_booked');
  });
});
