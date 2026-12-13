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
 * TASK-296 (`BIZ-12` E) rides it too: a type of `kind = service` takes
 * service terms (a duration and a price type) checked by
 * `validateServiceTerms` (`service_terms_invalid`), refuses a unit price
 * (`not_for_services`), and cannot be published without a duration
 * (`service_terms_required`). Moving a product to a goods type clears its
 * terms; moving it to a service type clears its unit price.
 *
 * Spec answers are a business's catalogue data, not personal data: they go
 * with the product row (`ON DELETE CASCADE`) and no data-rights contributor
 * answers for them.
 */

import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import {
  cleanSpecValues,
  NOT_FOR_SERVICES,
  ProductServiceTermsSchema,
  SERVICE_TERMS_INVALID,
  SERVICE_TERMS_REQUIRED,
  validateServiceTerms,
  type ProductServiceTerms,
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
  | 'unit_pricing_invalid'
  | typeof SERVICE_TERMS_INVALID
  | typeof SERVICE_TERMS_REQUIRED
  | typeof NOT_FOR_SERVICES;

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
  /** TASK-296: the service terms to store; null clears them, `undefined` keeps them. */
  readonly serviceTerms?: ProductServiceTerms | null;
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
  /** TASK-296: a service's terms, null to clear, `undefined` to keep. */
  readonly serviceTerms?: unknown;
  /**
   * TASK-296: the product's price after the write, which a "starts at" or a
   * range is judged against, and whether the write changes it (so terms
   * already stored are judged again).
   */
  readonly priceMinor?: number | null;
  readonly priceChanged?: boolean;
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
    serviceTerms: ProductServiceTerms | null;
  }> {
    const [productTypeId, pricing, terms] = await Promise.all([
      this.store.typeOfProduct(productId),
      this.store.unitPricingFor([productId]),
      this.store.serviceTermsFor([productId]),
    ]);
    const unitPricing = pricing.get(productId) ?? null;
    // TASK-296: only a service-kind type's terms are shown.
    const none = { productTypeId: null, specs: [], unitPricing, serviceTerms: null };
    if (productTypeId === null) return none;
    const [type, values] = await Promise.all([
      this.store.findById(productTypeId),
      this.store.valuesFor(productId),
    ]);
    if (type === undefined) return none;
    const serviceTerms = type.kind === 'service' ? (terms.get(productId) ?? null) : null;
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
    return { productTypeId, specs, unitPricing, serviceTerms };
  }

  /** TASK-293 · the unit price inputs of a page of products (a catalogue grid). */
  async unitPricingFor(productIds: readonly string[]): Promise<Map<string, ProductUnitPricing>> {
    return this.store.unitPricingFor(productIds);
  }

  /**
   * TASK-296 · the service terms of a page of products (a catalogue grid). A
   * write clears them when a product leaves a service type, so a stored set is
   * a service's.
   */
  async serviceTermsFor(productIds: readonly string[]): Promise<Map<string, ProductServiceTerms>> {
    return this.store.serviceTermsFor(productIds);
  }

  /**
   * Decide what a write does to the type and the answers, or refuse it.
   * Nothing is written here; {@link apply} does that inside the transaction.
   */
  async plan(input: ProductSpecWriteInput): Promise<ProductSpecPlan> {
    const parsedPricing = parseUnitPricing(input.unitPricing);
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

    // TASK-296: a service's terms and the unit price it may not have.
    const service = type?.kind === 'service';
    // Leaving a service clears its terms; only then is the old type read.
    const leavingService =
      typeChanged && current !== null && (await this.store.findById(current))?.kind === 'service';
    const { unitPricing, serviceTerms } = await this.planService(input, {
      service,
      typeChanged,
      leavingService,
      unitPricing: parsedPricing,
    });
    const priced = {
      ...(unitPricing === undefined ? {} : { unitPricing }),
      ...(serviceTerms === undefined ? {} : { serviceTerms }),
    };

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

  /**
   * TASK-296 · what the write does to a service's terms and to the unit price,
   * or the refusal. A goods type (or none) takes no terms, and leaving a
   * service clears them; a service takes no unit price, and becoming one
   * clears it; a write that leaves a service live must hold a duration.
   */
  private async planService(
    input: ProductSpecWriteInput,
    context: {
      readonly service: boolean;
      readonly typeChanged: boolean;
      readonly leavingService: boolean;
      readonly unitPricing: ProductUnitPricing | null | undefined;
    },
  ): Promise<{
    unitPricing: ProductUnitPricing | null | undefined;
    serviceTerms: ProductServiceTerms | null | undefined;
  }> {
    const submitted = input.serviceTerms === undefined ? undefined : plainTerms(input.serviceTerms);
    if (!context.service) {
      if (submitted !== undefined && submitted !== null) {
        const message = 'Only a service type takes a duration and a price type.';
        throw new ProductSpecRejectedError(
          SERVICE_TERMS_INVALID,
          [{ path: 'serviceTerms', code: SERVICE_TERMS_INVALID, message }],
          message,
        );
      }
      // Leaving a service (or an explicit null) clears the terms.
      const serviceTerms = context.leavingService || submitted === null ? null : undefined;
      return { unitPricing: context.unitPricing, serviceTerms };
    }

    if (context.unitPricing !== undefined && context.unitPricing !== null) {
      const message = 'A service has no unit price: it is priced by the visit, not per 100 g.';
      throw new ProductSpecRejectedError(
        NOT_FOR_SERVICES,
        [{ path: 'unitPricing', code: NOT_FOR_SERVICES, message }],
        message,
      );
    }
    // Becoming a service clears a unit price the product had as goods.
    const unitPricing = context.typeChanged ? null : context.unitPricing;

    const price = input.priceMinor ?? null;
    // The terms the product will hold: the submitted set, or what it holds now.
    let effective: ProductServiceTerms | null = null;
    if (submitted !== undefined && submitted !== null) {
      const problems = validateServiceTerms(submitted, price);
      if (problems.length > 0) {
        throw new ProductSpecRejectedError(
          SERVICE_TERMS_INVALID,
          problems,
          'The duration or price type is not in a form this service takes.',
        );
      }
      effective = ProductServiceTermsSchema.parse(submitted);
    }
    // Stored terms are always a service's: leaving a service clears them.
    if (submitted === undefined && input.productId !== null) {
      effective =
        (await this.store.serviceTermsFor([input.productId])).get(input.productId) ?? null;
      // A price edit is judged against the terms already stored (a range's maximum).
      if (effective !== null && input.priceChanged === true) {
        const problems = validateServiceTerms(effective, price);
        if (problems.length > 0) {
          throw new ProductSpecRejectedError(
            SERVICE_TERMS_INVALID,
            problems,
            'The price no longer fits this service’s price type.',
          );
        }
      }
    }
    if (input.forPublish && effective === null) throw serviceTermsRequired();

    return { unitPricing, serviceTerms: submitted === undefined ? undefined : effective };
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
    if (plan.serviceTerms !== undefined) {
      await this.store.setServiceTerms(productId, plan.serviceTerms, manager);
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
    // TASK-296: a service goes live with its duration and price type.
    if (type.kind === 'service') {
      const terms = await this.store.serviceTermsFor([productId], manager);
      if (!terms.has(productId)) throw serviceTermsRequired();
    }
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

/**
 * A plain `{ durationMinutes, … }` from a DTO instance (TASK-296), so the
 * `.strict()` schema sees only what was sent — an unsent optional field is an
 * own `undefined` property on the instance (the TASK-196 rule). Null stays null.
 */
function plainTerms(value: unknown): unknown {
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(([, entry]) => entry !== undefined),
  );
}

function serviceTermsRequired(): ProductSpecRejectedError {
  const message = 'Give this service its duration before publishing.';
  return new ProductSpecRejectedError(
    SERVICE_TERMS_REQUIRED,
    [{ path: 'serviceTerms.durationMinutes', code: SERVICE_TERMS_REQUIRED, message }],
    message,
  );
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
