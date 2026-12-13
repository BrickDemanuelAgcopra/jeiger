/**
 * A product's variants — TASK-294 (`BIZ-12` C, `BIZ-3`; PDD §8.15 C, PRD §12
 * q1500).
 *
 * The shape of TASK-292's `ProductTypeService`: a write is **planned** before
 * the product's transaction opens (axes parsed, at most
 * {@link MAX_VARIANT_AXES} of them, each combination one of theirs, the stock
 * word of the product's vocabulary) and **applied** inside it. The plan also
 * carries what the product row must say afterwards — its price is the lowest
 * active priced combination's ("from ₱X", `fromPriceMinor`) and its stock is
 * available while any combination is (`stockStatusOfVariants`) — so the
 * product's own columns and its combinations commit together, and every reader
 * of `products.price_minor` (masonry, search, events, quotes) keeps a price.
 *
 * Editing the axes reconciles the stored rows (`reconcileVariants`): a
 * combination that still exists keeps its id and what it was priced at, one
 * whose option left an axis is archived (a gift may name it), and a new one
 * starts unpriced in the product's stock status.
 *
 * {@link saleVariant} is the one answer a sale reads: commerce asks it through
 * `ProductService`, never the table.
 */

import { Injectable, UnprocessableEntityException } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { z } from 'zod';
import {
  fromPriceMinor,
  MAX_VARIANT_AXES,
  ProductVariantAxesSchema,
  ProductVariantWriteSchema,
  reconcileVariants,
  stockStatusOfVariants,
  stockVocabularyOf,
  TOO_MANY_VARIANT_AXES,
  validateVariantWrites,
  VARIANT_INVALID,
  variantCombinations,
  variantKeyOf,
  variantLabelOf,
  variantSelectable,
  type FieldError,
  type ProductVariant,
  type ProductVariantAxes,
  type ProductVariantWrite,
  type StockStatus,
} from '@jeiger/contracts';

import {
  ProductVariantStore,
  type StoredVariant,
  type VariantValues,
} from './product-variant.store.js';

export type ProductVariantRefusal = typeof TOO_MANY_VARIANT_AXES | typeof VARIANT_INVALID;

/** A 422 in the `details.fieldErrors` shape the dashboard merges under each box. */
export class ProductVariantRejectedError extends UnprocessableEntityException {
  constructor(
    readonly reason: ProductVariantRefusal,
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
    this.name = 'ProductVariantRejectedError';
  }
}

/** One combination a plan writes: an existing row's id, or none for a new row. */
export interface PlannedVariant extends VariantValues {
  readonly id?: string;
}

/** What a write does to the axes and the combinations, decided before the transaction. */
export interface ProductVariantPlan {
  readonly axes: ProductVariantAxes;
  readonly variants: readonly PlannedVariant[];
  readonly archiveIds: readonly string[];
  /** Every photo an option or a combination names: each must be one of the product's. */
  readonly imageIds: readonly string[];
  /** The product's price after the write; `undefined` leaves it as it is. */
  readonly priceMinor?: number;
  /** The product's stock status after the write; `undefined` leaves it as it is. */
  readonly stockStatus?: StockStatus;
}

export interface ProductVariantWriteInput {
  /** Null when creating. */
  readonly productId: string | null;
  /** `undefined` keeps the axes; null or `[]` removes the variants. */
  readonly variantAxes: unknown;
  /** `undefined` keeps what each combination holds. */
  readonly variants: unknown;
  /** The product's stock status after the write: a new combination's, and the vocabulary. */
  readonly productStockStatus: StockStatus;
}

/** What a sale reads (a gift's price): no variants, one is needed, it cannot be sold, or it. */
export type SaleVariant =
  | { readonly kind: 'none' }
  | { readonly kind: 'required' }
  | { readonly kind: 'unavailable' }
  | {
      readonly kind: 'variant';
      readonly id: string;
      readonly label: string;
      readonly priceMinor: number | null;
      readonly stockStatus: StockStatus;
    };

const VariantWritesSchema = z.array(ProductVariantWriteSchema);

/** The read a product page and the dashboard take. */
export interface ProductVariantsView {
  readonly variantAxes: ProductVariantAxes;
  readonly variants: ProductVariant[];
}

@Injectable()
export class ProductVariantService {
  constructor(private readonly store: ProductVariantStore) {}

  /** The axes and the active combinations, in picker order. */
  async variantsFor(productId: string): Promise<ProductVariantsView> {
    const [variantAxes, stored] = await Promise.all([
      this.store.axesOf(productId),
      this.store.variantsOf(productId, { activeOnly: true }),
    ]);
    return { variantAxes, variants: stored.map(toWire) };
  }

  /** Which of these products are sold in variants: a page of cards says "from ₱X". */
  async withVariants(productIds: readonly string[]): Promise<Set<string>> {
    return this.store.withVariants(productIds);
  }

  /**
   * The combination a sale is for, read on the server: a product with active
   * combinations needs one (`required`), and it must be that product's, active
   * and available now or ahead (`unavailable` otherwise). A product without
   * variants refuses an id (`unavailable`) rather than ignoring it.
   */
  async saleVariant(productId: string, variantId: string | null | undefined): Promise<SaleVariant> {
    const active = await this.store.variantsOf(productId, { activeOnly: true });
    if (active.length === 0) {
      return variantId == null ? { kind: 'none' } : { kind: 'unavailable' };
    }
    if (variantId == null) return { kind: 'required' };
    const variant = active.find((candidate) => candidate.id === variantId);
    if (variant === undefined || !variantSelectable(variant)) return { kind: 'unavailable' };
    return {
      kind: 'variant',
      id: variant.id,
      label: variantLabelOf(variant.options),
      priceMinor: variant.priceMinor,
      stockStatus: variant.stockStatus,
    };
  }

  /**
   * An active combination of this product whatever its stock — what a Wishlist
   * entry may name (a sold-out size can still be wished for) and what an event's
   * estimate prices. Undefined for an archived, foreign or unknown id.
   */
  async activeVariant(
    productId: string,
    variantId: string,
  ): Promise<Extract<SaleVariant, { kind: 'variant' }> | undefined> {
    const variant = await this.store.findVariant(productId, variantId);
    if (variant === undefined || variant.status !== 'active') return undefined;
    return {
      kind: 'variant',
      id: variant.id,
      label: variantLabelOf(variant.options),
      priceMinor: variant.priceMinor,
      stockStatus: variant.stockStatus,
    };
  }

  /**
   * Decide what a write does to the axes and the combinations, or refuse it.
   * Nothing is written here; {@link apply} does that inside the transaction.
   */
  async plan(input: ProductVariantWriteInput): Promise<ProductVariantPlan | undefined> {
    if (input.variantAxes === undefined && input.variants === undefined) return undefined;

    const axes =
      input.variantAxes === undefined
        ? input.productId === null
          ? []
          : await this.store.axesOf(input.productId)
        : parseAxes(input.variantAxes);
    const writes = input.variants === undefined ? [] : parseWrites(input.variants);

    const vocabulary = stockVocabularyOf(input.productStockStatus);
    const problems = validateVariantWrites(axes, writes, vocabulary);
    if (problems.length > 0) {
      throw new ProductVariantRejectedError(
        VARIANT_INVALID,
        problems,
        problems[0]?.message ?? 'Some combinations are not this product’s.',
      );
    }

    const existing = input.productId === null ? [] : await this.store.variantsOf(input.productId);
    const { keep, archive } = reconcileVariants(axes, existing);
    const kept = new Map(keep.map((row) => [variantKeyOf(row.options), row]));
    const written = new Map(writes.map((write) => [variantKeyOf(write.options), write]));

    const variants: PlannedVariant[] = variantCombinations(axes).map((options, position) => {
      const key = variantKeyOf(options);
      const row = kept.get(key);
      const write = written.get(key);
      const planned: PlannedVariant = {
        options,
        sku: pick(write?.sku, row?.sku ?? null),
        priceMinor: pick(write?.priceMinor, row?.priceMinor ?? null),
        stockStatus:
          write?.stockStatus ??
          (row !== undefined && stockVocabularyOf(row.stockStatus) === vocabulary
            ? row.stockStatus
            : input.productStockStatus),
        imageId: pick(write?.imageId, row?.imageId ?? null),
        position,
      };
      return row === undefined ? planned : Object.assign(planned, { id: row.id });
    });

    const imageIds = new Set<string>();
    for (const axis of axes) {
      for (const option of axis.options) if (option.imageId !== null) imageIds.add(option.imageId);
    }
    for (const variant of variants) if (variant.imageId !== null) imageIds.add(variant.imageId);

    const priceMinor = fromPriceMinor(variants);
    const stockStatus = stockStatusOfVariants(variants);
    return {
      axes,
      variants,
      archiveIds: archive.map((row) => row.id),
      imageIds: [...imageIds],
      ...(priceMinor === null ? {} : { priceMinor }),
      ...(stockStatus === null ? {} : { stockStatus }),
    };
  }

  /** Write a plan inside the product's transaction. */
  async apply(manager: EntityManager, productId: string, plan: ProductVariantPlan): Promise<void> {
    await this.store.setAxes(productId, plan.axes, manager);
    await this.store.archive(plan.archiveIds, manager);
    for (const variant of plan.variants) {
      // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection
      if (variant.id === undefined) await this.store.insert(productId, variant, manager);
      // oxlint-disable-next-line no-await-in-loop -- one transaction, one connection
      else await this.store.update(variant.id, variant, manager);
    }
  }
}

/** A written field wins when it was sent (null clears it); otherwise the row's. */
function pick<T>(written: T | null | undefined, held: T | null): T | null {
  return written === undefined ? held : written;
}

function toWire(variant: StoredVariant): ProductVariant {
  return {
    id: variant.id,
    options: variant.options,
    sku: variant.sku,
    priceMinor: variant.priceMinor,
    stockStatus: variant.stockStatus,
    imageId: variant.imageId,
  };
}

function refusal(
  reason: ProductVariantRefusal,
  path: string,
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  message: string,
): ProductVariantRejectedError {
  return new ProductVariantRejectedError(
    reason,
    issues.map((issue) => ({
      path: [path, ...issue.path.map(String)].join('.'),
      code: reason,
      message: issue.message,
    })),
    message,
  );
}

/**
 * The axes a write sent, as plain objects (a DTO instance carries every
 * declared field as an own `undefined`, which a `.strict()` schema refuses):
 * a third axis is the named refusal, anything else off-shape `variant_invalid`.
 */
function parseAxes(value: unknown): ProductVariantAxes {
  if (value === null) return [];
  if (!Array.isArray(value)) {
    throw refusal(VARIANT_INVALID, 'variantAxes', [], 'The variant axes are not a list.');
  }
  if (value.length > MAX_VARIANT_AXES) {
    throw refusal(
      TOO_MANY_VARIANT_AXES,
      'variantAxes',
      [
        {
          path: [MAX_VARIANT_AXES],
          message: `A product varies on at most ${MAX_VARIANT_AXES} things.`,
        },
      ],
      `A product varies on at most ${MAX_VARIANT_AXES} things, such as colour and size.`,
    );
  }
  const plain = value.map((axis: unknown) => {
    const record = (typeof axis === 'object' && axis !== null ? axis : {}) as {
      name?: unknown;
      options?: unknown;
    };
    return {
      name: record.name,
      options: Array.isArray(record.options)
        ? record.options.map((option: unknown) => {
            const entry = (typeof option === 'object' && option !== null ? option : {}) as {
              value?: unknown;
              imageId?: unknown;
            };
            return { value: entry.value, imageId: entry.imageId ?? null };
          })
        : record.options,
    };
  });
  const parsed = ProductVariantAxesSchema.safeParse(plain);
  if (!parsed.success) {
    throw refusal(
      VARIANT_INVALID,
      'variantAxes',
      parsed.error.issues,
      parsed.error.issues[0]?.message ?? 'The variant axes are not in a form a product takes.',
    );
  }
  return parsed.data;
}

function parseWrites(value: unknown): ProductVariantWrite[] {
  const plain = Array.isArray(value)
    ? value.map((write: unknown) => {
        const record = (typeof write === 'object' && write !== null ? write : {}) as Record<
          string,
          unknown
        >;
        return Object.fromEntries(
          ['options', 'sku', 'priceMinor', 'stockStatus', 'imageId']
            .filter((key) => record[key] !== undefined)
            .map((key) => [key, record[key]]),
        );
      })
    : value;
  const parsed = VariantWritesSchema.safeParse(plain);
  if (!parsed.success) {
    throw refusal(
      VARIANT_INVALID,
      'variants',
      parsed.error.issues,
      'Some combinations are not in a form a product takes.',
    );
  }
  return parsed.data;
}
