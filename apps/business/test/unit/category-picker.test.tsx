/**
 * Picking from a tree of over a thousand categories (TASK-273 · `TAX-1`,
 * `BIZ-2`, `BIZ-3`).
 *
 * Both trees mirror Yelp's list, so the product editor's box has a search
 * beside it and the listing's checkboxes are folded by root and searchable.
 * These pin what the forms send: narrowing never drops the chosen option, the
 * chosen categories are sent by hidden inputs whatever is on screen, a search
 * finds a kind by its root's name, and a fold draws its boxes only when opened.
 */

import { render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { describe, expect, it } from 'vitest';
import type { Category } from '@jeiger/contracts';

import messages from '../../messages/en.json';
import esMessages from '../../messages/es.json';
import {
  CategoryChecklist,
  categoryPathOf,
  useCategoryChecklistLabels,
} from '@/components/category-checklist';
import { CategorySearchSelect } from '@/components/category-search-select';
import { useCappedSelection } from '@/lib/capped-selection';
import { narrowCategoryOptions } from '@/lib/product-form';

// Radix's checkbox measures itself; jsdom has no ResizeObserver.
globalThis.ResizeObserver ??= class {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
};

let next = 0;
function row(overrides: Partial<Category> & Pick<Category, 'slug' | 'name'>): Category {
  next += 1;
  return {
    id: `00000000-0000-4000-8000-${String(next).padStart(12, '0')}`,
    kind: 'business',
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

const sports = row({ slug: 'sports-recreation', name: 'Sports & Recreation' });
const bowling = row({ slug: 'bowling-alleys', name: 'Bowling Alleys', parentId: sports.id });
const yoga = row({ slug: 'yoga', name: 'Yoga', parentId: sports.id, position: 1 });
const events = row({ slug: 'events-venues', name: 'Events & Venues', position: 1 });
const hotelsHere = row({ slug: 'hotels', name: 'Hotels', parentId: events.id });
const lodging = row({ slug: 'hotels-lodging', name: 'Hotels & Lodging', position: 2 });
const hotels = row({ slug: 'hotels', name: 'Hotels', parentId: lodging.id });
const bicycles = row({ slug: 'bicycles', name: 'Bicycles', position: 3 });
const ROWS = [sports, bowling, yoga, events, hotelsHere, lodging, hotels, bicycles];

const OPTIONS = [
  { value: '', label: '—' },
  { value: 'a', label: 'Sports & Recreation › Bowling Alleys' },
  { value: 'b', label: 'Sports & Recreation › Yoga' },
  { value: 'c', label: 'Food & Drink › Cafés' },
];

describe('narrowCategoryOptions', () => {
  it('keeps every option for an empty search', () => {
    expect(narrowCategoryOptions(OPTIONS, '  ', '')).toEqual(OPTIONS);
  });

  it('matches every word against the path, ignoring case and accents', () => {
    expect(narrowCategoryOptions(OPTIONS, 'bowl', '').map((o) => o.value)).toEqual(['', 'a']);
    expect(narrowCategoryOptions(OPTIONS, 'sports yoga', '').map((o) => o.value)).toEqual([
      '',
      'b',
    ]);
    expect(narrowCategoryOptions(OPTIONS, 'CAFE', '').map((o) => o.value)).toEqual(['', 'c']);
    expect(narrowCategoryOptions(OPTIONS, 'recreation', '').map((o) => o.value)).toEqual([
      '',
      'a',
      'b',
    ]);
  });

  it('never drops the option chosen now', () => {
    expect(narrowCategoryOptions(OPTIONS, 'bowl', 'c').map((o) => o.value)).toEqual(['', 'a', 'c']);
  });
});

function withIntl(node: React.ReactNode): React.JSX.Element {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <form data-testid="form">{node}</form>
    </NextIntlClientProvider>
  );
}

function sent(name: string): string[] {
  const form = screen.getByTestId('form') as HTMLFormElement;
  return new FormData(form).getAll(name).map(String);
}

describe('CategorySearchSelect', () => {
  it('narrows the box as somebody types, keeps the saved choice, and Enter submits nothing', async () => {
    const user = userEvent.setup();
    render(
      withIntl(
        <CategorySearchSelect
          name="categoryId"
          label="Category"
          hint="hint"
          searchLabel="Find a category"
          searchPlaceholder="Bowling…"
          matches={(count) => `${count} match`}
          options={OPTIONS}
          defaultValue="c"
        />,
      ),
    );
    const box = screen.getByLabelText('Category') as HTMLSelectElement;
    expect(box.options).toHaveLength(4);

    const search = screen.getByLabelText('Find a category');
    await user.type(search, 'bowl{Enter}');
    expect([...box.options].map((option) => option.value)).toEqual(['', 'a', 'c']);
    expect(screen.getByText('1 match')).toBeTruthy();
    expect(sent('categoryId')).toEqual(['c']);

    await user.selectOptions(box, 'a');
    await user.clear(search);
    await user.type(search, 'yoga');
    expect([...box.options].map((option) => option.value)).toEqual(['', 'a', 'b']);
    expect(sent('categoryId')).toEqual(['a']);
  });
});

function Checklist({ initial }: { readonly initial?: readonly string[] }): React.JSX.Element {
  const picked = useCappedSelection(3, initial);
  const labels = useCategoryChecklistLabels();
  return <CategoryChecklist categories={ROWS} picked={picked} name="categoryIds" labels={labels} />;
}

describe('CategoryChecklist', () => {
  it('folds each root and draws its boxes only once it is opened', async () => {
    const user = userEvent.setup();
    render(withIntl(<Checklist />));
    expect(screen.queryByRole('checkbox', { name: 'Bowling Alleys' })).toBeNull();
    // A root with no kinds is a box, not a fold.
    expect(screen.getByRole('checkbox', { name: 'Bicycles' })).toBeTruthy();

    await user.click(screen.getByText('Sports & Recreation', { exact: false }));
    // `toggle` is queued as a task after the summary's click.
    await user.click(await screen.findByRole('checkbox', { name: 'Bowling Alleys' }));
    expect(sent('categoryIds')).toEqual([bowling.id]);
  });

  it('finds a kind by its root’s name, labelled by path, so two Hotels are told apart', async () => {
    const user = userEvent.setup();
    render(withIntl(<Checklist />));
    await user.type(screen.getByLabelText('Find a category'), 'hotels');
    const results = screen.getByRole('checkbox', { name: 'Hotels & Lodging › Hotels' });
    expect(screen.getByRole('checkbox', { name: 'Events & Venues › Hotels' })).toBeTruthy();
    expect(screen.getByText('3 categories match')).toBeTruthy();
    await user.click(results);
    expect(sent('categoryIds')).toEqual([hotels.id]);
  });

  it('sends what is chosen whatever is on screen, and a chip removes it', async () => {
    const user = userEvent.setup();
    render(withIntl(<Checklist initial={[yoga.id, hotels.id]} />));
    // Nothing is open and nothing is searched: both are still sent, in order.
    expect(sent('categoryIds')).toEqual([yoga.id, hotels.id]);

    const chosen = screen.getByRole('list', { name: 'Chosen categories' });
    await user.click(
      within(chosen).getByRole('button', { name: 'Remove Sports & Recreation › Yoga' }),
    );
    expect(sent('categoryIds')).toEqual([hotels.id]);
  });

  it('words every label in both languages', () => {
    for (const catalogue of [messages, esMessages]) {
      expect(Object.keys(catalogue.categoryPicker).toSorted()).toEqual(
        ['chosen', 'matches', 'more', 'remove', 'search', 'searchPlaceholder'].toSorted(),
      );
    }
    for (const catalogue of [messages.products, esMessages.products]) {
      expect(catalogue.categorySearch).toBeTruthy();
      expect(catalogue.categoryMatches).toBeTruthy();
    }
  });
});

describe('categoryPathOf', () => {
  it('names a kind by its root, a root by itself, and an unknown id as itself', () => {
    expect(categoryPathOf(ROWS, hotelsHere.id)).toBe('Events & Venues › Hotels');
    expect(categoryPathOf(ROWS, bicycles.id)).toBe('Bicycles');
    expect(categoryPathOf(ROWS, 'gone')).toBe('gone');
  });
});
