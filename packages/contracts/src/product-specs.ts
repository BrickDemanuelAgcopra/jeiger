/**
 * Product types and their specifications — `BIZ-12` part A, `BIZ-3`
 * (PDD §8.15, PRD §12 q1500, TASK-292).
 *
 * The product tree is Yelp's business categories (q1490), where one Grocery
 * sells sardines and shampoo, so a category cannot say which details a product
 * has. A **product type** (Lazada's product leaf: "Canned Fish & Seafood",
 * "Dresses", "Smartphones") is picked after the category, from the types linked
 * to that category or its root, and carries the specification fields.
 *
 * ## One rule, here
 *
 * {@link validateSpecValues} is pure so the dashboard's form and the API apply
 * the identical check: the API refuses a write with `spec_invalid` at
 * `specs.<key>`, and refuses **publishing** while a required field is empty
 * (`spec_required`), so a draft saves half-filled.
 *
 * ## What a value is, per input
 *
 * | input           | value                                              |
 * | --------------- | -------------------------------------------------- |
 * | `text`          | a string                                           |
 * | `number`        | a finite number                                    |
 * | `quantity`      | `{ amount, unit }`, the unit one of the field's    |
 * | `date`          | `yyyy-mm-dd`                                       |
 * | `single_select` | an option key, or typed text when `allowCustom`    |
 * | `multi_select`  | a list of the same                                 |
 * | `boolean`       | `true` / `false`                                   |
 *
 * A typed value on a select is Shopee's combo box (`value_id = 0`): any text
 * that is not one of the option keys, kept as written.
 *
 * Written without ES2023 copy methods (`toSorted`), which the phone's runtime
 * may lack (q856).
 */

import { z } from 'zod';

import type { FieldError } from './errors.js';
import { IdSchema } from './primitives.js';

/*
 * ---------------------------------------------------------------------------
 * Vocabularies
 * ---------------------------------------------------------------------------
 */

/** Goods are stocked; a service (TASK-296) asks a duration and a price type. */
export const PRODUCT_TYPE_KINDS = ['goods', 'service'] as const;
export const ProductTypeKindSchema = z.enum(PRODUCT_TYPE_KINDS);
export type ProductTypeKind = z.infer<typeof ProductTypeKindSchema>;

/** A disabled type is no longer offered; products filed under it keep it. */
export const PRODUCT_TYPE_STATUSES = ['active', 'disabled'] as const;
export const ProductTypeStatusSchema = z.enum(PRODUCT_TYPE_STATUSES);
export type ProductTypeStatus = z.infer<typeof ProductTypeStatusSchema>;

/** How a specification field is answered (PDD §8.15 A). */
export const PRODUCT_SPEC_INPUTS = [
  'text',
  'number',
  'quantity',
  'date',
  'single_select',
  'multi_select',
  'boolean',
] as const;
export const ProductSpecInputSchema = z.enum(PRODUCT_SPEC_INPUTS);
export type ProductSpecInput = z.infer<typeof ProductSpecInputSchema>;

/** A field or option key: lower snake case, as stored. */
export const ProductSpecKeySchema = z.string().regex(/^[a-z][a-z0-9_]{0,59}$/u);

/** The longest text answer, and the longest typed value on a select. */
export const PRODUCT_SPEC_TEXT_MAX = 500;
export const PRODUCT_SPEC_CUSTOM_MAX = 120;
/** How many choices a multi-select answer may hold. */
export const PRODUCT_SPEC_MULTI_MAX = 30;

/*
 * ---------------------------------------------------------------------------
 * Types and fields, as the API answers them
 * ---------------------------------------------------------------------------
 */

export const ProductSpecOptionSchema = z
  .object({ key: ProductSpecKeySchema, label: z.string().min(1).max(120) })
  .strict();
export type ProductSpecOption = z.infer<typeof ProductSpecOptionSchema>;

export const ProductSpecFieldSchema = z
  .object({
    id: IdSchema,
    key: ProductSpecKeySchema,
    label: z.string().min(1).max(120),
    input: ProductSpecInputSchema,
    /** A `quantity`'s units, the first the default ("g", "kg"). Empty otherwise. */
    units: z.array(z.string().min(1).max(20)).max(20),
    /** A select's choices, in order. Empty otherwise. */
    options: z.array(ProductSpecOptionSchema).max(200),
    /** A select also takes typed text. */
    allowCustom: z.boolean(),
    /** Checked only when the product is published. */
    required: z.boolean(),
    position: z.int().min(0),
  })
  .strict();
export type ProductSpecField = z.infer<typeof ProductSpecFieldSchema>;

export const ProductTypeSchema = z
  .object({
    id: IdSchema,
    key: ProductSpecKeySchema,
    label: z.string().min(1).max(120),
    /** Where the leaf sits on the platform it was read from ("Groceries › … › Canned Fish & Seafood"). */
    path: z.string().max(300).nullable(),
    kind: ProductTypeKindSchema,
    /** The variant axes offered first (TASK-294). */
    suggestedAxes: z.array(z.string().min(1).max(60)).max(2),
    status: ProductTypeStatusSchema,
    position: z.int().min(0),
    /** The product categories it is offered under; a root covers its kinds. */
    categoryIds: z.array(IdSchema),
    /** In form order. */
    fields: z.array(ProductSpecFieldSchema),
  })
  .strict();
export type ProductType = z.infer<typeof ProductTypeSchema>;

/** `GET /product-types?categoryId=`. */
export const ProductTypePageSchema = z.object({ items: z.array(ProductTypeSchema) }).strict();
export type ProductTypePage = z.infer<typeof ProductTypePageSchema>;

/*
 * ---------------------------------------------------------------------------
 * Values
 * ---------------------------------------------------------------------------
 */

export const ProductSpecQuantitySchema = z
  .object({ amount: z.number(), unit: z.string().min(1).max(20) })
  .strict();
export type ProductSpecQuantity = z.infer<typeof ProductSpecQuantitySchema>;

/** Any one answer, before it is checked against its field. */
export const ProductSpecValueSchema = z.union([
  z.string().max(PRODUCT_SPEC_TEXT_MAX * 2),
  z.number(),
  z.boolean(),
  z.array(z.string().max(PRODUCT_SPEC_TEXT_MAX)).max(PRODUCT_SPEC_MULTI_MAX * 2),
  ProductSpecQuantitySchema,
]);
export type ProductSpecValue = z.infer<typeof ProductSpecValueSchema>;

/**
 * A write's answers, field key → value. `null` (or an empty string or list)
 * leaves the field empty; the set replaces the product's answers whole.
 */
export const ProductSpecValuesSchema = z
  .record(ProductSpecKeySchema, ProductSpecValueSchema.nullable())
  .refine((values) => Object.keys(values).length <= 200, 'At most 200 specifications.');
export type ProductSpecValues = z.infer<typeof ProductSpecValuesSchema>;

/**
 * One answered field on a product read, in field order.
 *
 * `value` is the stored answer (what the editor puts back in its box);
 * `valueLabels` are a select's option labels, a typed value as written, and
 * empty for every other input.
 */
export const ProductSpecSchema = z
  .object({
    key: ProductSpecKeySchema,
    label: z.string(),
    input: ProductSpecInputSchema,
    value: ProductSpecValueSchema,
    valueLabels: z.array(z.string()),
  })
  .strict();
export type ProductSpec = z.infer<typeof ProductSpecSchema>;

/*
 * ---------------------------------------------------------------------------
 * The rule
 * ---------------------------------------------------------------------------
 */

/** The field-error codes {@link validateSpecValues} answers. */
export type ProductSpecProblem = 'spec_invalid' | 'spec_required';

/** The field shape the rule needs: what a seed or a fake can supply. */
export type ProductSpecRuleField = Pick<
  ProductSpecField,
  'key' | 'label' | 'input' | 'units' | 'options' | 'allowCustom' | 'required'
>;

/** Whether an answer counts as "left empty". */
export function isSpecValueEmpty(value: ProductSpecValue | null | undefined): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

function selectChoiceValid(field: ProductSpecRuleField, choice: string): boolean {
  if (field.options.some((option) => option.key === choice)) return true;
  const typed = choice.trim();
  return field.allowCustom && typed.length > 0 && typed.length <= PRODUCT_SPEC_CUSTOM_MAX;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

/** Why one non-empty answer does not fit its field, or `null` when it does. */
function invalidReason(field: ProductSpecRuleField, value: ProductSpecValue): string | null {
  switch (field.input) {
    case 'text':
      return typeof value === 'string' && value.trim().length <= PRODUCT_SPEC_TEXT_MAX
        ? null
        : `${field.label} is text of at most ${String(PRODUCT_SPEC_TEXT_MAX)} characters.`;
    case 'number':
      return typeof value === 'number' && Number.isFinite(value)
        ? null
        : `${field.label} is a number.`;
    case 'quantity': {
      if (typeof value !== 'object' || value === null || Array.isArray(value)) {
        return `${field.label} is an amount and a unit.`;
      }
      if (!Number.isFinite(value.amount) || value.amount < 0) {
        return `${field.label} is an amount of zero or more.`;
      }
      return field.units.includes(value.unit)
        ? null
        : `${field.label} is measured in ${field.units.join(', ')}.`;
    }
    case 'date':
      return typeof value === 'string' && isIsoDate(value)
        ? null
        : `${field.label} is a date (yyyy-mm-dd).`;
    case 'single_select':
      return typeof value === 'string' && selectChoiceValid(field, value)
        ? null
        : `${field.label} is one of its choices.`;
    case 'multi_select': {
      if (!Array.isArray(value) || value.length > PRODUCT_SPEC_MULTI_MAX) {
        return `${field.label} is a list of at most ${String(PRODUCT_SPEC_MULTI_MAX)} choices.`;
      }
      if (new Set(value).size !== value.length) return `${field.label} lists a choice twice.`;
      return value.every((choice) => selectChoiceValid(field, choice))
        ? null
        : `${field.label} is a list of its choices.`;
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : `${field.label} is yes or no.`;
  }
}

/**
 * Check a product's answers against its type's fields.
 *
 * Every problem names its field (`specs.<key>`): a key the type has no field
 * for, or a value that does not fit the field's input, is `spec_invalid`; an
 * empty required field is `spec_required`, and only when `forPublish` — a
 * draft saves half-filled. Problems follow the fields' order, then unknown keys.
 */
export function validateSpecValues(
  fields: readonly ProductSpecRuleField[],
  values: Readonly<Record<string, ProductSpecValue | null | undefined>>,
  options: { readonly forPublish: boolean },
): readonly FieldError[] {
  const problems: FieldError[] = [];
  const known = new Set(fields.map((field) => field.key));

  for (const field of fields) {
    const value = values[field.key];
    if (isSpecValueEmpty(value)) {
      if (options.forPublish && field.required) {
        problems.push({
          path: `specs.${field.key}`,
          code: 'spec_required',
          message: `${field.label} is required before the product is published.`,
        });
      }
      continue;
    }
    const reason = invalidReason(field, value as ProductSpecValue);
    if (reason !== null) {
      problems.push({ path: `specs.${field.key}`, code: 'spec_invalid', message: reason });
    }
  }

  for (const key of Object.keys(values)) {
    if (!known.has(key) && !isSpecValueEmpty(values[key])) {
      problems.push({
        path: `specs.${key}`,
        code: 'spec_invalid',
        message: 'This product type has no such specification.',
      });
    }
  }
  return problems;
}

/**
 * The answers to store: the empty ones dropped, text trimmed. Run after
 * {@link validateSpecValues} has found nothing.
 */
export function cleanSpecValues(
  values: Readonly<Record<string, ProductSpecValue | null | undefined>>,
): Record<string, ProductSpecValue> {
  const cleaned: Record<string, ProductSpecValue> = {};
  for (const [key, value] of Object.entries(values)) {
    if (isSpecValueEmpty(value)) continue;
    if (typeof value === 'string') cleaned[key] = value.trim();
    else if (Array.isArray(value)) cleaned[key] = value.map((choice) => choice.trim());
    else cleaned[key] = value as ProductSpecValue;
  }
  return cleaned;
}

/** A select answer's labels: an option's label, or a typed value as written. */
export function specValueLabels(
  field: Pick<ProductSpecField, 'input' | 'options'>,
  value: ProductSpecValue,
): string[] {
  if (field.input !== 'single_select' && field.input !== 'multi_select') return [];
  const choices = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return choices.map(
    (choice) => field.options.find((option) => option.key === choice)?.label ?? choice,
  );
}

/**
 * One specification as a page shows it: a number in the viewer's locale, a
 * quantity with its unit ("155 g"), a date in the locale's medium form, yes or
 * no in the caller's words, and a select's labels joined.
 */
export function formatProductSpec(
  spec: Pick<ProductSpec, 'input' | 'value' | 'valueLabels'>,
  locale: string,
  words: { readonly yes: string; readonly no: string },
): string {
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: 3 });
  const { value } = spec;
  switch (spec.input) {
    case 'number':
      return typeof value === 'number' ? number.format(value) : String(value);
    case 'quantity':
      return typeof value === 'object' && value !== null && !Array.isArray(value)
        ? `${number.format(value.amount)} ${value.unit}`
        : String(value);
    case 'date':
      return typeof value === 'string' && isIsoDate(value)
        ? new Date(`${value}T00:00:00Z`).toLocaleDateString(locale, {
            timeZone: 'UTC',
            dateStyle: 'medium',
          })
        : String(value);
    case 'boolean':
      return value === true ? words.yes : words.no;
    case 'single_select':
    case 'multi_select':
      return spec.valueLabels.join(', ');
    case 'text':
      return String(value);
  }
}
