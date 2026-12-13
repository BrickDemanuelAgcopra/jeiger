/**
 * Product types and a product's specifications — TASK-292 (`BIZ-12` A,
 * `BIZ-3`; PDD §8.15, PRD §12 q1500).
 *
 * Three jobs, each the one place it happens:
 *
 * 1. **Which types a category offers** — those linked to the category or to its
 *    root (a root covers its kinds). The category's parent comes from
 *    `CategoryService`, never from the taxonomy's tables.
 * 2. **Planning a write** before the product's transaction opens: the type must
 *    be active and offered for the product's category, and the answers must
 *    pass `validateSpecValues` — `spec_invalid` at `specs.<key>` always, and
 *    `spec_required` only when the write leaves the product live. The plan is
 *    then applied **inside** the transaction: the answers replaced as a set, and
 *    a changed type dropping the answers to fields that are not the new type's.
 * 3. **Publishing** refuses while a required field is empty (`spec_required`),
 *    so a draft saves half-filled.
 *
 * TASK-293 (`BIZ-12` B) rides the same plan and apply: the unit price inputs
 * ("Contains", "Price per") are parsed with `ProductUnitPricingSchema`, a
 * measure and a base of two families refused as `unit_family_mismatch`, and
 * the four columns written in the product's transaction.
 *
 * Spec answers are a business's catalogue data, not personal data: they go
 * with the product row (`ON DELETE CASCADE`) and no data-rights contributor
 * answers for them.
 */

import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  cleanSpecValues,
  ProductSpecValuesSchema,
  ProductUnitPricingSchema,
  ProductUnitQuantitySchema,
  specValueLabels,
  UNIT_FAMILY_MISMATCH,
  unitFamiliesMatch,
  validateSpecValues,
  type FieldError,
  type ProductSpec,
  type ProductSpecValue,
  type ProductType,
  type ProductUnitPricing,
} from '@jeiger/contracts';

import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { ProductTypeStore } from './product-type.store.js';

export type ProductSpecRefusal =
  | 'spec_invalid'
  | 'spec_required'
  | 'unknown_product_type'
  | typeof UNIT_FAMILY_MISMATCH
  | 'unit_pricing_invalid';

/**
 * A 422 naming each field it refuses, in the `details.fieldErrors` shape
 * (`field`, `code`, `message`) that `detailFieldErrorsOf` reads, so a form puts
 * each sentence under its own box.
 */
export class ProductSpecRejectedError extends UnprocessableEntityException {
  constructor(
    readonly reason: ProductSpecRefusal,
    readonly problems: readonly FieldError[],
    message: string,
  ) {
    super({
      message,
      reason,
      fieldErrors: problems.map((problem) => ({
        field: problem.path,
        code: problem.code,
        message: problem.message,
      })),
    });
    this.name = 'ProductSpecRejectedError';
  }
}

/** What a write will do to the type and the answers, decided before the transaction. */
export interface ProductSpecPlan {
  /** The type after the write; written only when `typeChanged`. */
  readonly productTypeId: string | null;
  readonly typeChanged: boolean;
  /** The answers to store, replacing the set; `undefined` leaves them as they are. */
  readonly values?: readonly { readonly fieldId: string; readonly value: ProductSpecValue }[];
  /** TASK-293: the unit price inputs to store; null clears them, `undefined` keeps them. */
  readonly unitPricing?: ProductUnitPricing | null;
}

export interface ProductSpecWriteInput {
  /** Null when creating: there is no product yet. */
  readonly productId: string | null;
  /** The category after the write. */
  readonly categoryId: string | null;
  readonly categoryChanged: boolean;
  /** `undefined` keeps the type, `null` clears it. */
  readonly productTypeId: string | null | undefined;
  /** `undefined` keeps the answers (unless the type changes). */
  readonly specs: unknown;
  /** The write leaves the product live, so a required field must be answered. */
  readonly forPublish: boolean;
  /** TASK-293: `{ measure, base }`, null to clear, `undefined` to keep. */
  readonly unitPricing?: unknown;
}

@Injectable()
export class ProductTypeService {
  constructor(
    private readonly store: ProductTypeStore,
    private readonly categories: CategoryService,
  ) {}

  /** The active types, or those offered for a category (linked to it or to its root). */
  async list(categoryId?: string): Promise<ProductType[]> {
    if (categoryId === undefined) return this.store.list({ status: 'active' });
    const scope = await this.categoryScope(categoryId);
    if (scope.length === 0) return [];
    return this.store.list({ status: 'active', categoryIds: scope });
  }

  /** The category and its parent, or nothing for a category that does not exist. */
  private async categoryScope(categoryId: string): Promise<string[]> {
    const category = await this.categories.get(categoryId).catch(() => undefined);
    if (category === undefined) return [];
    return category.parentId === null ? [category.id] : [category.id, category.parentId];
  }

  /**
   * The product's type and its answered fields, in field order, and its unit
   * price inputs (TASK-293) — every product detail a single read carries.
   */
  async specsFor(productId: string): Promise<{
    productTypeId: string | null;
    specs: ProductSpec[];
    unitPricing: ProductUnitPricing | null;
  }> {
    const [productTypeId, pricing] = await Promise.all([
      this.store.typeOfProduct(productId),
      this.store.unitPricingFor([productId]),
    ]);
    const unitPricing = pricing.get(productId) ?? null;
    if (productTypeId === null) return { productTypeId: null, specs: [], unitPricing };
    const [type, values] = await Promise.all([
      this.store.findById(productTypeId),
      this.store.valuesFor(productId),
    ]);
    if (type === undefined) return { productTypeId: null, specs: [], unitPricing };
    const byField = new Map(values.map((entry) => [entry.fieldId, entry.value]));
    const specs: ProductSpec[] = [];
    for (const field of type.fields) {
      const value = byField.get(field.id);
      if (value === undefined) continue;
      specs.push({
        key: field.key,
        label: field.label,
        input: field.input,
        value,
        valueLabels: specValueLabels(field, value),
      });
    }
    return { productTypeId, specs, unitPricing };
  }

  /** TASK-293 · the unit price inputs of a page of products (a catalogue grid). */
  async unitPricingFor(productIds: readonly string[]): Promise<Map<string, ProductUnitPricing>> {
    return this.store.unitPricingFor(productIds);
  }

  /**
   * Decide what a write does to the type and the answers, or refuse it.
   * Nothing is written here; {@link apply} does that inside the transaction.
   */
  async plan(input: ProductSpecWriteInput): Promise<ProductSpecPlan> {
    const unitPricing = parseUnitPricing(input.unitPricing);
    const priced = unitPricing === undefined ? {} : { unitPricing };
    const current =
      input.productId === null ? null : await this.store.typeOfProduct(input.productId);
    const next = input.productTypeId === undefined ? current : input.productTypeId;
    const typeChanged = next !== current;

    let type: ProductType | undefined;
    if (next !== null) {
      type = await this.store.findById(next);
      if (typeChanged || input.categoryChanged) await this.assertOffered(type, input, typeChanged);
    }
    const fields = type?.fields ?? [];

    let submitted: Record<string, ProductSpecValue | null> | undefined;
    if (input.specs !== undefined) {
      const parsed = ProductSpecValuesSchema.safeParse(input.specs);
      if (!parsed.success) {
        const problems = parsed.error.issues.map((issue) => ({
          path: ['specs', ...issue.path.map(String)].join('.'),
          code: 'spec_invalid',
          message: issue.message,
        }));
        throw new ProductSpecRejectedError(
          'spec_invalid',
          problems,
          'Some specifications are not in a form this product type takes.',
        );
      }
      submitted = parsed.data;
    }

    // The answers the product will hold: the submitted set, or what it holds
    // now on the fields the (possibly new) type still has.
    let effective: Record<string, ProductSpecValue | null | undefined> = submitted ?? {};
    if (submitted === undefined && input.forPublish && input.productId !== null) {
      const ids = new Set(fields.map((field) => field.id));
      const held = await this.store.valuesFor(input.productId);
      effective = Object.fromEntries(
        held.filter((entry) => ids.has(entry.fieldId)).map((entry) => [entry.key, entry.value]),
      );
    }

    if (submitted !== undefined || input.forPublish) {
      const problems = validateSpecValues(fields, effective, { forPublish: input.forPublish });
      if (problems.length > 0) throw refusalOf(problems);
    }

    if (submitted === undefined) return { productTypeId: next, typeChanged, ...priced };
    const cleaned = cleanSpecValues(submitted);
    const byKey = new Map(fields.map((field) => [field.key, field.id]));
    const values = Object.entries(cleaned).flatMap(([key, value]) => {
      const fieldId = byKey.get(key);
      return fieldId === undefined ? [] : [{ fieldId, value }];
    });
    return { productTypeId: next, typeChanged, values, ...priced };
  }

  /** Write a plan inside the product's transaction. */
  async apply(manager: EntityManager, productId: string, plan: ProductSpecPlan): Promise<void> {
    if (plan.typeChanged) {
      await this.store.setProductType(productId, plan.productTypeId, manager);
    }
    if (plan.values !== undefined) {
      await this.store.replaceValues(productId, plan.values, manager);
    } else if (plan.typeChanged) {
      await this.store.dropValuesOutside(productId, plan.productTypeId, manager);
    }
    if (plan.unitPricing !== undefined) {
      await this.store.setUnitPricing(productId, plan.unitPricing, manager);
    }
  }

  /** Publishing: every required field of the product's type is answered. */
  async assertPublishable(productId: string, manager?: EntityManager): Promise<void> {
    const productTypeId = await this.store.typeOfProduct(productId, manager);
    if (productTypeId === null) return;
    const [type, held] = await Promise.all([
      this.store.findById(productTypeId, manager),
      this.store.valuesFor(productId, manager),
    ]);
    if (type === undefined) return;
    const values = Object.fromEntries(held.map((entry) => [entry.key, entry.value]));
    // Only the empty required fields: an answer an administrator's later edit
    // made invalid is the next save's to fix, not a reason to keep it offline.
    const missing = validateSpecValues(type.fields, values, { forPublish: true }).filter(
      (problem) => problem.code === 'spec_required',
    );
    if (missing.length > 0) throw refusalOf(missing);
  }

  private async assertOffered(
    type: ProductType | undefined,
    input: ProductSpecWriteInput,
    typeChanged: boolean,
  ): Promise<void> {
    const refusal = (message: string): ProductSpecRejectedError =>
      new ProductSpecRejectedError(
        'unknown_product_type',
        [{ path: 'productTypeId', code: 'unknown_product_type', message }],
        message,
      );
    if (type === undefined || (typeChanged && type.status !== 'active')) {
      throw refusal('Choose one of the product types offered for this category.');
    }
    if (input.categoryId === null) {
      throw refusal('Choose a category before choosing a product type.');
    }
    const scope = await this.categoryScope(input.categoryId);
    if (!type.categoryIds.some((id) => scope.includes(id))) {
      throw refusal(`${type.label} is not offered for this category. Choose another product type.`);
    }
  }
}

/**
 * The unit price inputs a write sent (TASK-293): `undefined` keeps, null
 * clears, and anything else must be one family's `{ measure, base }`. The
 * DTO has already checked the shape; the family is this rule's, and the
 * database's CHECK says the same.
 */
function parseUnitPricing(value: unknown): ProductUnitPricing | null | undefined {
  if (value === undefined || value === null) return value;
  const plain = plainPricing(value);
  const parsed = ProductUnitPricingSchema.safeParse(plain);
  if (parsed.success) return parsed.data;
  // Two well-formed quantities whose units are of two families: the named refusal.
  const measure = ProductUnitQuantitySchema.safeParse(plain?.measure);
  const base = ProductUnitQuantitySchema.safeParse(plain?.base);
  const mismatch =
    measure.success &&
    base.success &&
    !unitFamiliesMatch({ measure: measure.data, base: base.data });
  const reason = mismatch ? UNIT_FAMILY_MISMATCH : 'unit_pricing_invalid';
  const problems = parsed.error.issues.map((issue) => ({
    path: ['unitPricing', ...issue.path.map(String)].join('.'),
    code: reason,
    message: issue.message,
  }));
  throw new ProductSpecRejectedError(
    reason,
    problems,
    mismatch
      ? 'Price per must be in the same kind of unit as Contains (weight, volume or count).'
      : 'The unit price is not in a form this product takes.',
  );
}

interface PlainQuantity {
  readonly value: unknown;
  readonly unit: unknown;
}

/**
 * A plain `{ measure: { value, unit }, base: { value, unit } }` from a DTO
 * instance, so the `.strict()` schema sees only what was sent.
 */
function plainPricing(value: unknown): { measure: PlainQuantity; base: PlainQuantity } | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as { measure?: unknown; base?: unknown };
  return { measure: plainQuantity(record.measure), base: plainQuantity(record.base) };
}

function plainQuantity(side: unknown): PlainQuantity {
  if (typeof side !== 'object' || side === null) return { value: undefined, unit: undefined };
  const record = side as { value?: unknown; unit?: unknown };
  return { value: record.value, unit: record.unit };
}

function refusalOf(problems: readonly FieldError[]): ProductSpecRejectedError {
  const invalid = problems.some((problem) => problem.code !== 'spec_required');
  if (invalid) {
    return new ProductSpecRejectedError(
      'spec_invalid',
      problems,
      'Some specifications are not in a form this product type takes.',
    );
  }
  const labels = problems.map((problem) => problem.message.replace(/ is required.*$/u, ''));
  return new ProductSpecRejectedError(
    'spec_required',
    problems,
    `Fill in the required specifications before publishing: ${labels.join(', ')}.`,
  );
}
