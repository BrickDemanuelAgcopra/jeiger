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
  ProductServiceTermsSchema,
  ProductSpecValuesSchema,
  ProductUnitPricingSchema,
  ProductUnitSchema,
  ProductVariantAxisSchema,
  ProductVariantWriteSchema,
  STOCK_VOCABULARIES,
  defaultUnitBase,
  StockStatusSchema,
  fileableProductCategories,
  stockStatusInVocabulary,
  stockVocabularyFor,
  type Category,
  type FieldError,
  type ProductSpecValue,
  type ProductType,
  type ProductTypeKind,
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
    // TASK-292 · `BIZ-12`: the product type and its answers. The answers are
    // checked against the type's fields by the API (`validateSpecValues`),
    // which names each refusal `specs.<key>`.
    productTypeId: z.union([z.uuid(), z.null()]).optional(),
    specs: ProductSpecValuesSchema.optional(),
    // TASK-293 · `BIZ-12` B: "Contains" and "Price per", one unit family.
    unitPricing: ProductUnitPricingSchema.nullable().optional(),
    // TASK-294 · `BIZ-12` C: the variant axes and the combinations' price,
    // stock, SKU and photo. The two-axis cap is the API's 422
    // (`too_many_variant_axes`); the editor never offers a third.
    variantAxes: z.array(ProductVariantAxisSchema).nullable().optional(),
    variants: z.array(ProductVariantWriteSchema).optional(),
    // TASK-296 · `BIZ-12` E: a service's duration and price type. A range's
    // maximum against the price is the API's (`validateServiceTerms`).
    serviceTerms: ProductServiceTermsSchema.nullable().optional(),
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
  if (form.has('productTypeId')) {
    const productTypeId = emptyToNull(String(form.get('productTypeId') ?? ''));
    write['productTypeId'] = productTypeId;
    // No type, no answers: the API drops the old type's when the type goes.
    if (productTypeId !== null) write['specs'] = parseSpecFields(form);
  }
  if (form.has('unitMeasureValue')) write['unitPricing'] = parseUnitPricingFields(form);
  if (form.has('serviceDuration')) write['serviceTerms'] = parseServiceTermsFields(form);
  if (form.has(VARIANTS_FIELD)) Object.assign(write, parseVariantsField(form));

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
 * The unit price boxes as the API's `unitPricing` (TASK-293): an empty
 * "Contains" is `null` (no unit price), an empty "Price per" takes the
 * default for the measure's unit (`defaultUnitBase`), and a number that does
 * not parse is sent as `NaN`, so the schema refuses it at its own box.
 */
export function parseUnitPricingFields(form: FormData): Record<string, unknown> | null {
  const text = (name: string): string => String(form.get(name) ?? '').trim();
  const measureValue = text('unitMeasureValue');
  if (measureValue === '') return null;
  const measureUnit = text('unitMeasureUnit');
  const known = ProductUnitSchema.safeParse(measureUnit);
  const baseValue = text('unitBaseValue');
  // An unknown unit is sent as typed, and the schema refuses it at its box.
  const base =
    baseValue === '' && known.success
      ? defaultUnitBase(known.data)
      : { value: unitNumber(baseValue), unit: text('unitBaseUnit') };
  return { measure: { value: unitNumber(measureValue), unit: measureUnit }, base };
}

/**
 * A service's boxes as the API's `serviceTerms` (TASK-296): an empty Duration
 * is `null` (no terms), an empty "up to" is one length, the maximum price is
 * read only for a range and in minor units, and a box that does not parse is
 * sent as `NaN`, so the schema refuses it at its own path.
 */
export function parseServiceTermsFields(form: FormData): Record<string, unknown> | null {
  const text = (name: string): string => String(form.get(name) ?? '').trim();
  const duration = text('serviceDuration');
  if (duration === '') return null;
  const durationMax = text('serviceDurationMax');
  const priceType = text('servicePriceType') || 'fixed';
  const priceMax = text('servicePriceMax');
  const priceMaxMinor =
    priceType !== 'range' || priceMax === '' ? null : (toMinorUnits(priceMax) ?? Number.NaN);
  return {
    durationMinutes: wholeNumber(duration),
    durationMaxMinutes: durationMax === '' ? null : wholeNumber(durationMax),
    priceType,
    priceMaxMinor,
  };
}

function wholeNumber(value: string): number {
  const parsed = Number(value.replace(/,/gu, ''));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

function unitNumber(value: string): number {
  const parsed = Number(value.replace(/,/gu, ''));
  return Number.isFinite(parsed) ? parsed : Number.NaN;
}

/** The hidden field the variants editor writes its state to (TASK-294). */
export const VARIANTS_FIELD = 'variantsJson';

/** One grid row as the variants editor keeps it: the price as typed. */
export interface VariantRowState {
  readonly options: readonly string[];
  readonly price: string;
  readonly stockStatus: StockStatus;
  readonly sku: string;
  readonly imageId: string | null;
}

/** The variants editor's state, serialised into {@link VARIANTS_FIELD}. */
export interface VariantsFieldState {
  readonly axes: readonly {
    readonly name: string;
    readonly options: readonly { readonly value: string; readonly imageId: string | null }[];
  }[];
  readonly rows: readonly VariantRowState[];
}

/**
 * The variants editor's field as the API's `variantAxes` and `variants`
 * (TASK-294). A price is converted here, once, like the product's: an empty
 * box is `null` (not priced yet), and one that does not parse is sent as
 * `NaN`, so the schema refuses it at `variants.<i>.priceMinor`. An empty SKU
 * is `null`. A field that is not the editor's JSON is left out.
 */
export function parseVariantsField(form: FormData): Record<string, unknown> {
  let state: VariantsFieldState;
  try {
    state = JSON.parse(String(form.get(VARIANTS_FIELD) ?? '')) as VariantsFieldState;
  } catch {
    return {};
  }
  if (!Array.isArray(state.axes) || !Array.isArray(state.rows)) return {};
  const axes: VariantsFieldState['axes'] = state.axes;
  const rows: VariantsFieldState['rows'] = state.rows;
  return {
    variantAxes: axes.map((axis) => ({
      name: String(axis.name).trim(),
      options: axis.options.map((option) => ({
        value: String(option.value).trim(),
        imageId: option.imageId ?? null,
      })),
    })),
    variants: rows.map((row) => {
      const minor = toMinorUnits(row.price);
      return {
        options: [...row.options],
        priceMinor: minor === null && row.price.trim().length > 0 ? Number.NaN : minor,
        stockStatus: row.stockStatus,
        sku: emptyToNull(row.sku),
        imageId: row.imageId,
      };
    }),
  };
}

/** A select's "Other…" choice: the typed value is in `specCustom.<key>`. */
export const SPEC_OTHER = '__other';

/**
 * The specification boxes as the API's `specs` (TASK-292). Each field the form
 * drew states its input in a hidden `specInput.<key>`; its value is
 * `spec.<key>` (repeated for a multi-select), a quantity's unit
 * `specUnit.<key>` and a select's typed value `specCustom.<key>`. An empty box
 * is `null`, and a number that does not parse is sent as typed, so the API
 * refuses it at its own field (`spec_invalid`).
 */
export function parseSpecFields(form: FormData): Record<string, ProductSpecValue | null> {
  const specs: Record<string, ProductSpecValue | null> = {};
  for (const [name, raw] of form.entries()) {
    if (!name.startsWith('specInput.')) continue;
    const key = name.slice('specInput.'.length);
    const text = (prefix: string): string => String(form.get(`${prefix}.${key}`) ?? '').trim();
    const value = text('spec');
    switch (String(raw)) {
      case 'number':
        specs[key] = value === '' ? null : toSpecNumber(value);
        break;
      case 'quantity': {
        const amount = toSpecNumber(value);
        // An amount that does not parse is refused by the schema at this field.
        specs[key] =
          value === ''
            ? null
            : { amount: typeof amount === 'number' ? amount : Number.NaN, unit: text('specUnit') };
        break;
      }
      case 'single_select':
        specs[key] = value === SPEC_OTHER ? emptyToNull(text('specCustom')) : emptyToNull(value);
        break;
      case 'multi_select': {
        const chosen = form
          .getAll(`spec.${key}`)
          .map((choice) => String(choice).trim())
          .filter((choice) => choice !== '');
        const all = [...new Set([...chosen, ...splitTags(text('specCustom'))])];
        specs[key] = all.length === 0 ? null : all;
        break;
      }
      case 'boolean':
        specs[key] = value === 'true' ? true : value === 'false' ? false : null;
        break;
      default:
        specs[key] = emptyToNull(value);
    }
  }
  return specs;
}

function toSpecNumber(value: string): number | string {
  const parsed = Number(value.replace(/,/gu, ''));
  return Number.isFinite(parsed) ? parsed : value;
}

/**
 * The types offered for a category (TASK-292): those linked to it or to its
 * root — the API's own rule for `GET /product-types?categoryId=`.
 */
export function productTypesForCategory(
  types: readonly ProductType[],
  categories: readonly Category[],
  categoryId: string | null,
): ProductType[] {
  if (categoryId === null || categoryId === '') return [];
  const parentId = categories.find((category) => category.id === categoryId)?.parentId ?? null;
  const scope = parentId === null ? [categoryId] : [categoryId, parentId];
  return types.filter((type) => type.categoryIds.some((id) => scope.includes(id)));
}

/** `specs.<key>…` refusals by field key, as `required` or `invalid` (TASK-292). */
export function specErrorsOf(
  fieldErrors: readonly FieldError[],
): ReadonlyMap<string, 'required' | 'invalid'> {
  const errors = new Map<string, 'required' | 'invalid'>();
  for (const error of fieldErrors) {
    const [head, key] = error.path.split('.');
    if (head !== 'specs' || key === undefined || key === '') continue;
    if (errors.get(key) !== 'invalid') {
      errors.set(key, error.code === 'spec_required' ? 'required' : 'invalid');
    }
  }
  return errors;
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
  'productTypeId',
  'unitPricing',
  'serviceTerms',
  'variantAxes',
  'variants',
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
  /** TASK-296: a service-kind type is booked whatever its root. */
  kind?: ProductTypeKind | null,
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
  return stockVocabularyFor(
    current !== undefined && current.parentId === null ? current.slug : null,
    kind,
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
