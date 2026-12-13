/**
 * The product editor's "Product type" box and its specification fields
 * (TASK-292 · `BIZ-12` A, PDD §8.15).
 *
 * Pins what the form sends: the box offers the category's types (its own and
 * its root's), the sardines, dress and phone types draw their own fields, each
 * input kind is read back into the API's `specs`, a draft's empty boxes are
 * `null`, and a refusal at `specs.<key>` lands under its own field.
 */

import { render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { Category, ProductSpecField, ProductType } from '@jeiger/contracts';

import messages from '../../messages/en.json';
import { ProductSpecFields } from '@/components/products/product-spec-fields';
import {
  parseProductForm,
  parseSpecFields,
  productTypesForCategory,
  ProductWriteSchema,
  SPEC_OTHER,
  specErrorsOf,
} from '@/lib/product-form';

// Radix's checkbox measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function category(n: number, slug: string, parentId: string | null): Category {
  return {
    id: id(n),
    kind: 'product',
    parentId,
    name: slug,
    slug,
    icon: null,
    imageUrl: null,
    synonyms: [],
    seo: {},
    status: 'active',
    position: 0,
    createdAt: '2026-12-12T00:00:00.000Z',
    updatedAt: '2026-12-12T00:00:00.000Z',
  };
}

const FOOD = category(1, 'food-drink', null);
const GROCERY = category(2, 'grocery', FOOD.id);
const FASHION = category(3, 'fashion-accessories', null);
const WOMENS = category(4, 'womenscloth', FASHION.id);
const SHOPPING = category(5, 'shopping', null);
const PHONES = category(6, 'mobilephones', SHOPPING.id);
const CATEGORIES = [FOOD, GROCERY, FASHION, WOMENS, SHOPPING, PHONES];

let nextField = 100;
function field(
  key: string,
  input: ProductSpecField['input'],
  extra: Partial<ProductSpecField> = {},
): ProductSpecField {
  nextField += 1;
  return {
    id: id(nextField),
    key,
    label: key,
    input,
    units: [],
    options: [],
    allowCustom: false,
    required: false,
    position: 0,
    ...extra,
  };
}

function type(n: number, key: string, categoryIds: string[], fields: ProductSpecField[]) {
  return {
    id: id(n),
    key,
    label: key,
    path: null,
    kind: 'goods',
    suggestedAxes: [],
    status: 'active',
    position: n,
    categoryIds,
    fields,
  } satisfies ProductType;
}

const SARDINES = type(
  50,
  'canned_fish_seafood',
  [GROCERY.id],
  [
    field('brand', 'text'),
    field('net_weight', 'quantity', { units: ['g', 'kg'] }),
    field('expiry_date', 'date'),
  ],
);
const DRESSES = type(
  51,
  'dresses',
  [FASHION.id],
  [
    field('dress_length', 'single_select', {
      options: [
        { key: 'mini', label: 'Mini' },
        { key: 'maxi', label: 'Maxi' },
      ],
    }),
    field('clothing_material', 'multi_select', {
      allowCustom: true,
      options: [
        { key: 'cotton', label: 'Cotton' },
        { key: 'linen', label: 'Linen' },
      ],
    }),
  ],
);
const PHONES_TYPE = type(
  52,
  'smartphones',
  [PHONES.id],
  [
    field('brand', 'single_select', {
      allowCustom: true,
      required: true,
      options: [{ key: 'samsung', label: 'Samsung' }],
    }),
    field('storage', 'quantity', { units: ['GB', 'TB'], required: true }),
    field('sim_slots', 'number'),
    field('nfc', 'boolean'),
  ],
);
const TYPES = [SARDINES, DRESSES, PHONES_TYPE];

function form(entries: [string, string][]): FormData {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
}

describe('productTypesForCategory', () => {
  it('offers a kind the types linked to it and to its root', () => {
    expect(productTypesForCategory(TYPES, CATEGORIES, GROCERY.id).map((t) => t.key)).toEqual([
      'canned_fish_seafood',
    ]);
    expect(productTypesForCategory(TYPES, CATEGORIES, WOMENS.id).map((t) => t.key)).toEqual([
      'dresses',
    ]);
    expect(productTypesForCategory(TYPES, CATEGORIES, '')).toEqual([]);
  });
});

describe('parseSpecFields', () => {
  it('reads every input kind into the API’s shape', () => {
    const specs = parseSpecFields(
      form([
        ['specInput.brand', 'single_select'],
        ['spec.brand', SPEC_OTHER],
        ['specCustom.brand', ' Cherry Mobile '],
        ['specInput.storage', 'quantity'],
        ['spec.storage', '256'],
        ['specUnit.storage', 'GB'],
        ['specInput.sim_slots', 'number'],
        ['spec.sim_slots', '2'],
        ['specInput.nfc', 'boolean'],
        ['spec.nfc', 'true'],
        ['specInput.material', 'multi_select'],
        ['spec.material', 'cotton'],
        ['specCustom.material', 'piña, cotton'],
        ['specInput.expiry', 'date'],
        ['spec.expiry', '2027-02-28'],
        ['specInput.note', 'text'],
        ['spec.note', '  five cans '],
      ]),
    );
    expect(specs).toEqual({
      brand: 'Cherry Mobile',
      storage: { amount: 256, unit: 'GB' },
      sim_slots: 2,
      nfc: true,
      material: ['cotton', 'piña'],
      expiry: '2027-02-28',
      note: 'five cans',
    });
  });

  it('sends an empty box as null, so a draft saves half-filled', () => {
    expect(
      parseSpecFields(
        form([
          ['specInput.storage', 'quantity'],
          ['spec.storage', ''],
          ['specUnit.storage', 'GB'],
          ['specInput.nfc', 'boolean'],
          ['spec.nfc', ''],
          ['specInput.material', 'multi_select'],
        ]),
      ),
    ).toEqual({ storage: null, nfc: null, material: null });
  });

  it('sends a number that does not parse as typed, for the API to refuse at its field', () => {
    expect(
      parseSpecFields(
        form([
          ['specInput.sim_slots', 'number'],
          ['spec.sim_slots', 'two'],
        ]),
      ),
    ).toEqual({ sim_slots: 'two' });
  });

  it('sends a type and its answers, and no answers when the type is cleared', () => {
    const typed = parseProductForm(
      form([
        ['name', 'Galaxy'],
        ['productTypeId', PHONES_TYPE.id],
        ['specInput.sim_slots', 'number'],
        ['spec.sim_slots', '2'],
      ]),
    );
    expect(ProductWriteSchema.parse(typed)).toMatchObject({
      productTypeId: PHONES_TYPE.id,
      specs: { sim_slots: 2 },
    });
    const cleared = parseProductForm(
      form([
        ['name', 'Galaxy'],
        ['productTypeId', ''],
      ]),
    );
    expect(cleared).toEqual({ name: 'Galaxy', productTypeId: null });
  });

  it('names each refused field by its key', () => {
    const errors = specErrorsOf([
      { path: 'specs.storage', code: 'spec_required', message: '' },
      { path: 'specs.brand', code: 'spec_invalid', message: '' },
      { path: 'name', code: 'too_small', message: '' },
    ]);
    expect([...errors]).toEqual([
      ['storage', 'required'],
      ['brand', 'invalid'],
    ]);
  });
});

function draw(categoryId: string, extra: Partial<Parameters<typeof ProductSpecFields>[0]> = {}) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <form data-testid="form">
        <ProductSpecFields
          types={TYPES}
          categories={CATEGORIES}
          categoryId={categoryId}
          savedTypeId={null}
          savedSpecs={[]}
          specErrors={new Map()}
          {...extra}
        />
      </form>
    </NextIntlClientProvider>,
  );
}

const formData = (): FormData => new FormData(screen.getByTestId('form') as HTMLFormElement);

describe('ProductSpecFields', () => {
  it('draws the sardines type’s own fields, and reads them back', async () => {
    draw(GROCERY.id, { savedTypeId: SARDINES.id });
    expect(screen.getByLabelText('brand')).toBeTruthy();
    expect(screen.getByLabelText('expiry_date').getAttribute('type')).toBe('date');
    await userEvent.type(screen.getByLabelText('net_weight'), '155');
    const data = formData();
    expect(data.get('productTypeId')).toBe(SARDINES.id);
    expect(parseSpecFields(data)).toEqual({
      brand: null,
      net_weight: { amount: 155, unit: 'g' },
      expiry_date: null,
    });
  });

  it('draws the dress type’s choices and checkboxes', () => {
    draw(WOMENS.id, { savedTypeId: DRESSES.id });
    expect(screen.getByRole('option', { name: 'Maxi' })).toBeTruthy();
    expect(screen.getByRole('checkbox', { name: 'Linen' })).toBeTruthy();
  });

  it('marks the phone type’s required fields and puts back what was saved', () => {
    draw(PHONES.id, {
      savedTypeId: PHONES_TYPE.id,
      savedSpecs: [
        {
          key: 'storage',
          label: 'storage',
          input: 'quantity',
          value: { amount: 1, unit: 'TB' },
          valueLabels: [],
        },
        { key: 'brand', label: 'brand', input: 'single_select', value: 'Cherry', valueLabels: [] },
      ],
    });
    expect(screen.getByLabelText('storage *')).toBeTruthy();
    const specs = parseSpecFields(formData());
    expect(specs['storage']).toEqual({ amount: 1, unit: 'TB' });
    // A typed brand comes back as "Other…" with its text.
    expect(specs['brand']).toBe('Cherry');
  });

  it('offers no type the category is not linked to, and clears a saved one', () => {
    draw(GROCERY.id, { savedTypeId: PHONES_TYPE.id });
    expect(screen.queryByRole('option', { name: 'smartphones' })).toBeNull();
    expect(formData().get('productTypeId')).toBe('');
    expect(screen.queryByTestId('product-spec-fields')).toBeNull();
  });

  it('shows a refusal under its own field', () => {
    draw(PHONES.id, {
      savedTypeId: PHONES_TYPE.id,
      specErrors: new Map([['storage', 'Fill this in before publishing.']]),
    });
    expect(screen.getByText('Fill this in before publishing.')).toBeTruthy();
  });
});
