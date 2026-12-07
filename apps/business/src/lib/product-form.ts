/**
 * Turning the product editor's `FormData` into what the API accepts, and the
 * one place in this app that converts money.
 *
 * ## Minor units, converted once
 *
 * CLAUDE.md forbids float money. A form takes a decimal because that is what
 * people type — `12.50` — and `toMinorUnits` multiplies by 100 and rounds
 * **once**, here. Everything downstream, including the screen that renders it
 * back, works in integers.
 *
 * `Math.round` rather than a truncation: `12.345` typed into a price field is
 * somebody who meant `12.35` more often than `12.34`, and truncation compounds
 * across a catalogue. The rounding is visible in the value that comes back, so
 * it corrects itself the first time somebody looks.
 *
 * ## An empty price is `null`, not zero
 *
 * "From £12" and "free" and "we do not list a price" are three different
 * things, and a form that turned the third into the second would put `£0.00` on
 * every product whose price nobody filled in.
 */

import {
  STOCK_VOCABULARIES,
  StockStatusSchema,
  fileableProductCategories,
  stockStatusInVocabulary,
  stockVocabularyOfRoot,
  type Category,
  type FieldError,
  type StockStatus,
  type StockVocabulary,
} from '@jeiger/contracts';
import { z } from 'zod';

/** What `POST` and `PATCH` on a product accept. `.strict()`, like the API's. */
export const ProductWriteSchema = z
  .object({
    name: z.string().trim().min(1).max(2_000),
    description: z.string().max(20_000).nullish(),
    priceMinor: z.union([z.int().nonnegative(), z.null()]).optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/u, 'Expected a three-letter currency code')
      .optional(),
    categoryId: z.union([z.uuid(), z.null()]).optional(),
    tags: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
    images: z.array(z.uuid()).max(20).optional(),
    // The API's own vocabulary (`STOCK_STATUSES`), never a copy: a list of our own
    // offered `low_stock` and `made_to_order`, which the API refused with a bare
    // "Validation failed" on every save that chose them.
    stockStatus: StockStatusSchema.optional(),
    url: z.union([z.url(), z.null()]).optional(),
  })
  .strict();
export type ProductWrite = z.infer<typeof ProductWriteSchema>;

/**
 * A product's photos on their own: media ids in card order, no repeats. The
 * photo panel saves them apart from the content form (TASK-272).
 */
export const ProductImagesSchema = z
  .array(z.uuid())
  .max(20)
  .refine((ids) => new Set(ids).size === ids.length, 'A photo is listed twice.');

export function parseProductForm(form: FormData): Record<string, unknown> {
  const write: Record<string, unknown> = {
    name: String(form.get('name') ?? '').trim(),
  };

  if (form.has('description')) {
    write['description'] = emptyToNull(String(form.get('description') ?? ''));
  }
  if (form.has('price')) {
    const price = String(form.get('price') ?? '');
    const minor = toMinorUnits(price);
    // A box somebody typed into that is not a price is refused on the price
    // box (`NaN` fails `z.int()` at `priceMinor`), never saved as "no price".
    write['priceMinor'] = minor === null && price.trim().length > 0 ? Number.NaN : minor;
  }
  if (form.has('currency')) {
    const currency = String(form.get('currency') ?? '')
      .trim()
      .toUpperCase();
    // Omitted rather than sent empty: the API falls back to
    // `locale.default_currency`, which is the right answer for a business that
    // has not chosen one.
    if (currency.length > 0) write['currency'] = currency;
  }
  if (form.has('categoryId')) {
    write['categoryId'] = emptyToNull(String(form.get('categoryId') ?? ''));
  }
  if (form.has('tags')) write['tags'] = splitTags(String(form.get('tags') ?? ''));
  if (form.has('stockStatus')) write['stockStatus'] = String(form.get('stockStatus') ?? '');
  if (form.has('url')) write['url'] = emptyToNull(String(form.get('url') ?? ''));

  // Repeated `images` fields, in the order the gallery editor listed them —
  // which is the order they will appear, so it is the order sent.
  if (form.has('images')) {
    write['images'] = form
      .getAll('images')
      .map((value) => String(value))
      .filter((value) => value.length > 0);
  }

  return write;
}

/**
 * `"12.50"` → `1250`. `""` → `null`. Anything unparseable → `null`.
 *
 * `null` rather than an error for a malformed price, because the schema above
 * is what reports it: a value this returns as `null` for garbage would be
 * silently accepted, so the *form* marks the field required when a price is
 * expected and this stays total.
 */
export function toMinorUnits(value: string): number | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;

  const parsed = Number(trimmed.replace(/,/gu, ''));
  if (!Number.isFinite(parsed) || parsed < 0) return null;

  return Math.round(parsed * 100);
}

/** `1250` → `"12.50"`, for putting the stored value back in the input. */
export function fromMinorUnits(value: number | null): string {
  if (value === null) return '';
  return (value / 100).toFixed(2);
}

/** `"gift, hand made ,, vegan"` → `['gift', 'hand made', 'vegan']`. */
export function splitTags(value: string): string[] {
  return [
    ...new Set(
      value
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag.length > 0),
    ),
  ];
}

function emptyToNull(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * The editor's boxes, each worded by `products.errors.<control>`.
 *
 * A refusal names a body path — the API's `ValidationPipe` (`priceMinor`,
 * `stockStatus`, `tags`) or the zod check above (`tags.0`, `images.1`) — and
 * the form must say which box it was, in a sentence written for that box:
 * the editor once answered every one of them with a bare "Validation failed".
 */
export const PRODUCT_CONTROLS = [
  'name',
  'description',
  'price',
  'currency',
  'categoryId',
  'tags',
  'stockStatus',
  'url',
  'images',
] as const;
export type ProductControl = (typeof PRODUCT_CONTROLS)[number];

/** `priceMinor` → `price`, `tags.2` → `tags`; a path no box holds → `null`. */
export function productControlOf(path: string): ProductControl | null {
  const head = path.split('.')[0] ?? '';
  const control = head === 'priceMinor' ? 'price' : head;
  return (PRODUCT_CONTROLS as readonly string[]).includes(control)
    ? (control as ProductControl)
    : null;
}

/** The boxes a refusal names, in form order. */
export function productControlsWithErrors(
  fieldErrors: readonly FieldError[],
): readonly ProductControl[] {
  const named = new Set(fieldErrors.map((error) => productControlOf(error.path)));
  return PRODUCT_CONTROLS.filter((control) => named.has(control));
}

/** One option of the product editor's category box. */
export interface CategoryOption {
  readonly value: string;
  readonly label: string;
}

/**
 * The category box's options (TASK-257b): the most specific categories only
 * (`fileableProductCategories`), each labelled with its path ("Food & Drink ›
 * Drinks"), after the empty choice.
 *
 * A product already filed somewhere no longer offered (a root that has kinds,
 * a category since disabled) keeps that choice as an option worded by
 * `tooBroad`, so saving its other boxes does not silently clear the category;
 * the API checks a category only when it changes.
 */
export function productCategoryOptions(
  categories: readonly Category[],
  currentId: string | null,
  tooBroad: (name: string) => string,
): CategoryOption[] {
  const fileable = fileableProductCategories(categories);
  const options: CategoryOption[] = [
    { value: '', label: '—' },
    ...fileable.map((category) => ({ value: category.id, label: category.path.join(' › ') })),
  ];
  if (currentId !== null && !fileable.some((category) => category.id === currentId)) {
    const current = categories.find((category) => category.id === currentId);
    if (current !== undefined) options.push({ value: current.id, label: tooBroad(current.name) });
  }
  return options;
}

/** Lower case, accents dropped: "Cafés" is found by "cafe". */
function foldForSearch(text: string): string {
  return text
    .normalize('NFD')
    .replaceAll(/\p{Diacritic}/gu, '')
    .toLowerCase();
}

/**
 * The options a category search leaves (TASK-273 · `TAX-1`, `BIZ-3`).
 *
 * The trees mirror Yelp's list (over a thousand kinds), so the box is a native
 * `<select>` with a search beside it. Every word typed must appear in the
 * option's label, which is its path ("Sports & Recreation › Bowling Alleys"),
 * so a root's name finds all its kinds. The empty choice and `keep` (the value
 * chosen now) always stay, so narrowing the list never changes what is chosen.
 */
export function narrowCategoryOptions<T extends { readonly value: string; readonly label: string }>(
  options: readonly T[],
  query: string,
  keep: string,
): T[] {
  const words = foldForSearch(query)
    .split(/\s+/u)
    .filter((word) => word !== '');
  if (words.length === 0) return [...options];
  return options.filter((option) => {
    if (option.value === '' || option.value === keep) return true;
    const label = foldForSearch(option.label);
    return words.every((word) => label.includes(word));
  });
}

/**
 * The stock vocabulary a category is offered (TASK-275 · `BIZ-3`, q1491): a
 * product under Active Life, Event Planning & Services or Hotels & Travel is
 * booked — Open, Fully booked, Temporarily closed — and anything else is
 * stocked. Read from the category's root, walked up through `parentId`.
 */
export function stockVocabularyForCategory(
  categories: readonly Category[],
  categoryId: string | null,
): StockVocabulary {
  const byId = new Map(categories.map((category) => [category.id, category]));
  let current = categoryId === null || categoryId === '' ? undefined : byId.get(categoryId);
  // Bounded by the tree's size: a cycle in hand-edited data cannot hang the form.
  for (
    let step = 0;
    current !== undefined && current.parentId !== null && step < categories.length;
    step += 1
  ) {
    current = byId.get(current.parentId);
  }
  return stockVocabularyOfRoot(
    current !== undefined && current.parentId === null ? current.slug : null,
  );
}

/**
 * The stock box's options and the value it opens on: the category's
 * vocabulary, with the saved status carried across to its meaning there ("In
 * stock" on a court opens as "Open"), so saving writes the court's own word.
 */
export function stockStatusChoices(
  vocabulary: StockVocabulary,
  saved: StockStatus | null,
): { readonly options: readonly StockStatus[]; readonly selected: StockStatus } {
  const options = STOCK_VOCABULARIES[vocabulary];
  const fallback = options[0] ?? 'in_stock';
  return {
    options,
    selected: saved === null ? fallback : stockStatusInVocabulary(saved, vocabulary),
  };
}
