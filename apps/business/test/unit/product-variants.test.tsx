/**
 * The product editor's variants (TASK-294 · `BIZ-12` C, PDD §8.15 C).
 *
 * Pins what the editor sends and draws: two suggested axes and their options
 * give a dress in 3 colours × 4 sizes its 12 combinations, each row's price,
 * stock and SKU travel in the hidden field, a price is converted to minor units
 * once (an unreadable one is refused at `variants`), a third axis is never
 * offered, saved combinations come back into their rows, and an axis's removal
 * empties the grid.
 */

import { fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { ProductVariant, ProductVariantAxes } from '@jeiger/contracts';

import messages from '../../messages/en.json';
import { ProductVariantFields, rowsFor } from '@/components/products/product-variant-fields';
import {
  parseProductForm,
  parseVariantsField,
  productControlsWithErrors,
  ProductWriteSchema,
  VARIANTS_FIELD,
} from '@/lib/product-form';

function draw(
  savedAxes: ProductVariantAxes = [],
  savedVariants: readonly ProductVariant[] = [],
  suggestedAxes: readonly string[] = ['Color Family', 'Size'],
) {
  return render(
    <NextIntlClientProvider locale="en-PH" messages={messages}>
      <form data-testid="form">
        <input type="hidden" name="name" value="Haltered maxi dress" />
        <ProductVariantFields
          savedAxes={savedAxes}
          savedVariants={savedVariants}
          suggestedAxes={suggestedAxes}
          photos={[]}
          stockOptions={['in_stock', 'out_of_stock', 'preorder', 'discontinued']}
          stockDefault="in_stock"
        />
      </form>
    </NextIntlClientProvider>,
  );
}

const formData = (): FormData => new FormData(screen.getByTestId('form') as HTMLFormElement);

async function addOptions(axisIndex: number, values: readonly string[]): Promise<void> {
  const axis = screen.getByTestId(`variant-axis-${axisIndex}`);
  for (const value of values) {
    // oxlint-disable-next-line no-await-in-loop -- typed in order, like a person
    await userEvent.type(within(axis).getByLabelText('New option'), `${value}{Enter}`);
  }
}

const axis = (name: string, values: readonly string[]) => ({
  name,
  options: values.map((value) => ({ value, imageId: null })),
});

describe('the variants editor', () => {
  it('builds 12 combinations from the suggested Color Family × Size, each priced and stocked', async () => {
    draw();
    await userEvent.click(screen.getByRole('button', { name: 'Add Color Family' }));
    await userEvent.click(screen.getByRole('button', { name: 'Add Size' }));
    await addOptions(0, ['Navy', 'Red', 'Black']);
    await addOptions(1, ['S', 'M', 'L', 'XL']);

    const grid = screen.getByTestId('variant-grid');
    expect(within(grid).getAllByRole('row')).toHaveLength(13);
    expect(screen.getByText('12 combinations')).toBeTruthy();
    // Two axes: no third is offered.
    expect(screen.queryByRole('button', { name: 'Add an axis' })).toBeNull();
    expect(screen.getByText('A product varies on at most two axes.')).toBeTruthy();

    await userEvent.type(screen.getByLabelText('Price of Navy / M'), '1250');
    await userEvent.type(screen.getByLabelText('SKU of Navy / M'), 'DRESS-NAVY-M');
    fireEvent.change(screen.getByLabelText('Stock of Red / XL'), {
      target: { value: 'out_of_stock' },
    });

    const write = ProductWriteSchema.parse(parseProductForm(formData()));
    expect(write.variantAxes?.map((entry) => entry.name)).toEqual(['Color Family', 'Size']);
    expect(write.variants).toHaveLength(12);
    expect(write.variants?.[1]).toEqual({
      options: ['Navy', 'M'],
      priceMinor: 125_000,
      stockStatus: 'in_stock',
      sku: 'DRESS-NAVY-M',
      imageId: null,
    });
    expect(write.variants?.find((row) => row.options.join('/') === 'Red/XL')).toMatchObject({
      priceMinor: null,
      stockStatus: 'out_of_stock',
    });
  });

  it('refuses an unreadable price at the variants box', async () => {
    draw([axis('Size', ['M'])]);
    await userEvent.type(screen.getByLabelText('Price of M'), 'twelve');
    const parsed = ProductWriteSchema.safeParse(parseProductForm(formData()));
    expect(parsed.success).toBe(false);
    const paths = parsed.success
      ? []
      : parsed.error.issues.map((issue) => ({
          path: issue.path.join('.'),
          code: issue.code,
          message: issue.message,
        }));
    expect(productControlsWithErrors(paths)).toEqual(['variants']);
  });

  it('brings saved combinations back into their rows and keeps them when a size is added', async () => {
    draw(
      [axis('Storage Capacity', ['12GB+256GB'])],
      [
        {
          id: '29429429-4aaa-4aaa-8aaa-294294294001',
          options: ['12GB+256GB'],
          sku: 'S24-256',
          priceMinor: 6_499_900,
          stockStatus: 'in_stock',
          imageId: null,
        },
      ],
    );
    expect((screen.getByLabelText('Price of 12GB+256GB') as HTMLInputElement).value).toBe(
      '64999.00',
    );
    await addOptions(0, ['12GB+512GB']);
    expect((screen.getByLabelText('Price of 12GB+256GB') as HTMLInputElement).value).toBe(
      '64999.00',
    );
    expect((screen.getByLabelText('Price of 12GB+512GB') as HTMLInputElement).value).toBe('');
  });

  it('refuses an option listed twice, and empties the grid when the axis goes', async () => {
    draw([axis('Size', ['M'])]);
    await addOptions(0, ['m']);
    expect(within(screen.getByTestId('variant-grid')).getAllByRole('row')).toHaveLength(2);

    await userEvent.click(screen.getByRole('button', { name: 'Remove axis' }));
    expect(screen.queryByTestId('variant-grid')).toBeNull();
    expect(parseVariantsField(formData())).toEqual({ variantAxes: [], variants: [] });
  });

  it('leaves a field that is not the editor’s JSON out of the write', () => {
    const data = new FormData();
    data.set('name', 'x');
    data.set(VARIANTS_FIELD, '{not json');
    expect(parseProductForm(data)).toEqual({ name: 'x' });
  });

  it('keeps a row’s typing across a re-render (rowsFor)', () => {
    const held = new Map([
      [
        JSON.stringify(['M']),
        { options: ['M'], price: '9.00', stockStatus: 'in_stock' as const, sku: '', imageId: null },
      ],
    ]);
    expect(rowsFor([axis('Size', ['S', 'M'])], held, 'in_stock').map((row) => row.price)).toEqual([
      '',
      '9.00',
    ]);
  });
});
