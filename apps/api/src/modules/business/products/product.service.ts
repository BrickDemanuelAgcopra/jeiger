/**
 * `BIZ-3` — the product catalogue: create, price, feature, moderate, retire.
 *
 * The rules live here; the SQL is in `ProductStore` and the pure decisions
 * (`isProductUrlAllowed`, the price schema) are in `@jeiger/contracts`, so the
 * admin console and every client apply the identical ones.
 *
 * ## Five things worth reading before changing anything
 *
 * ### 1. Every limit is a `config` row, and it resolves at the listing's market
 *
 * `product.max_per_business`, `product.max_tags`, the two lengths and
 * `media.max_images_per_entity`. The scope comes from `BusinessService`'s own
 * `configContext` — the listing's country, derived from its `locations` row and
 * never from a caller-supplied field. The one ceiling that is *not* a config
 * row is the featured count, and that is the point of rule 3.
 *
 * ### 2. A product may only carry images that belong to it
 *
 * `products.images` is an ordering and a selection; the *ownership* is the
 * `media` row's `(owner_type, owner_id)`. Without this check an id copied from
 * another product — or guessed — would render on this card, because it is being
 * read through a product rather than through its own owner's gallery route.
 * The same guard `photo_prompt_answers` has in `modules/profile`, asked through
 * the same narrow port so this module never reads `media`.
 *
 * ### 3. The featured ceiling is an **entitlement**, not a setting
 *
 * Feature map §6 sells a business "Featured placement" and §29 requires the
 * matrix to be data, so `masonry.featured.buy` is a `limit` key: the plan says
 * how many at once. {@link setFeatured} takes the number the `@Requires()`
 * guard already resolved — the route reads it with `@Entitlement()`, so nothing
 * resolves the capability twice — and counts the business's current featured
 * rows inside the same transaction that sets the flag. Counting outside it
 * would let two concurrent requests both see "one below the limit".
 *
 * `null` means unmetered, which is what a boolean-shaped grant resolves to; the
 * check is skipped rather than treated as zero.
 *
 * ### 4. Moderation is a posture, and it applies to edits as well as creates
 *
 * `product.review_required` decides whether a write lands `active` or
 * `pending`. It applies on **edit** too, because the thing being moderated is
 * the content — a product approved as a coffee mug and then edited into
 * something else would otherwise never be seen again by the queue. An
 * `archived` product is left alone: it is not on sale, so there is nothing to
 * review.
 *
 * ### 5. Retiring is `archived`, never a delete
 *
 * An event's Theme, a gift and a wishlist all point at the row. `DELETE` on the
 * dashboard route archives; the row goes for real only when its business does
 * (`ON DELETE CASCADE`).
 */

import { Inject, Injectable, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  isProductUrlAllowed,
  type ConfigContext,
  type ProductBooking,
  type ProductStatus,
  type ProductWrite,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { BusinessService } from '../listing/business.service.js';
import { PRODUCT_OWNER_TYPE } from './product-media-owner.contributor.js';
import { PRODUCT_AUDIT_ACTIONS, PRODUCT_ENTITY_TYPES } from './product.constants.js';
import { ProductEvents } from './product.events.js';
import { ProductPermitService } from './product-permit.service.js';
import { ProductTypeService } from './product-type.service.js';
import { ProductVariantService, type SaleVariant } from './product-variant.service.js';
import { ProductStore, type ProductListFilter } from './product.store.js';
import type { ProductRow } from './entities/product.entity.js';

/** A refusal the caller can act on. Mapped to a 400/403/404/409 by the controller. */
export class ProductRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'slug_taken'
      | 'too_long'
      | 'too_many'
      | 'too_many_featured'
      | 'unknown_image'
      | 'blocked_url'
      | 'unknown_category'
      | 'not_active',
    message: string,
  ) {
    super(message);
    this.name = 'ProductRejectedError';
  }
}

export interface CreateProductInput extends ProductWrite {
  readonly name: string;
}

@Injectable()
export class ProductService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: ProductStore,
    private readonly config: ConfigStore,
    private readonly businesses: BusinessService,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    private readonly events: ProductEvents,
    private readonly audit: AuditService,
    private readonly categories: CategoryService,
    /**
     * TASK-292 · the product type and its specifications (PDD §8.15). Absent in
     * a hand-built test, where a write carries neither.
     */
    @Optional() private readonly types?: ProductTypeService,
    /**
     * TASK-294 · the variant axes and combinations (PDD §8.15 C). Absent in a
     * hand-built test, where a write carries none.
     */
    @Optional() private readonly variants?: ProductVariantService,
    /**
     * TASK-295 · the permits a product's type requires (PDD §8.15 D), asked at
     * publishing. Absent in a hand-built test, where no type requires any.
     */
    @Optional() private readonly permits?: ProductPermitService,
  ) {}

  /**
   * TASK-294 · the combination a sale is for, read on the server — the port
   * commerce's gift checkout already holds, so it never reads the table. With
   * no variant service (a hand-built test) every product is one without.
   */
  async saleVariant(productId: string, variantId: string | null | undefined): Promise<SaleVariant> {
    if (this.variants === undefined) {
      return variantId == null ? { kind: 'none' } : { kind: 'unavailable' };
    }
    return this.variants.saleVariant(productId, variantId);
  }

  /**
   * TASK-294 · an active combination of this product whatever its stock, for a
   * Wishlist entry and an event's estimate; undefined for an archived, foreign
   * or unknown id, and always without a variant service.
   */
  async activeVariant(
    productId: string,
    variantId: string,
  ): Promise<Extract<SaleVariant, { kind: 'variant' }> | undefined> {
    return this.variants?.activeVariant(productId, variantId);
  }

  /**
   * One `admin_audit` row for a product change, inside the caller's
   * transaction.
   *
   * `businessId` rides along in `after` on every row so the dashboard's
   * activity log can be read two ways — by product, and by the listing the
   * product belongs to — without a join back to `products` for a row whose
   * product may since have been archived.
   */
  private async recordChange(
    manager: EntityManager,
    actorId: string | null,
    action: string,
    product: ProductRow,
    before: Record<string, unknown> | null,
    after: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: PRODUCT_ENTITY_TYPES.product,
        entityId: product.id,
        before,
        after: { ...after, businessId: product.businessId },
      },
      manager,
    );
  }

  /*
   * -------------------------------------------------------------------- reads
   */

  /**
   * TASK-296 · where a service's Book goes: the listing's slug, and whether it
   * takes appointments by its own Book button's rule (the `appointments`
   * attribute, `resolveBusinessActions`). The book page asks the appointment
   * mode itself, the listing's second gate (q530).
   */
  async bookingFor(businessId: string): Promise<ProductBooking> {
    const [business, keys] = await Promise.all([
      this.businesses.get(businessId),
      this.businesses.declaredAttributeKeys(businessId),
    ]);
    return { takesAppointments: keys.includes('appointments'), businessSlug: business.slug };
  }

  async get(id: string): Promise<ProductRow> {
    const row = await this.store.findById(id);
    if (row === undefined) throw new ProductRejectedError('not_found', 'No such product.');
    return row;
  }

  /** One product, or a 404 unless it is live. The public read. */
  async getPublic(id: string): Promise<ProductRow> {
    const row = await this.get(id);
    if (row.status !== 'active') throw new ProductRejectedError('not_found', 'No such product.');

    // A live product on a listing that is not published is still not public:
    // the §8 queue has not approved the business it belongs to.
    const business = await this.businesses.get(row.businessId).catch(() => undefined);
    if (business === undefined || business.status !== 'published') {
      throw new ProductRejectedError('not_found', 'No such product.');
    }
    return row;
  }

  async list(filter: ProductListFilter): Promise<{ items: ProductRow[]; total: number }> {
    return this.store.list(filter);
  }

  /** The `HOME-6` counters for one product, zeroed until the job has run. */
  async statsFor(productId: string) {
    return (
      (await this.store.statsFor(productId)) ?? {
        productId,
        likes: 0,
        wishlists: 0,
        rates: 0,
        gifts: 0,
        createEvents: 0,
        shares: 0,
        visits: 0,
        lastAggregatedAt: null,
      }
    );
  }

  /*
   * ------------------------------------------------------------------- create
   */

  async create(
    businessId: string,
    input: CreateProductInput,
    actorId: string | null,
  ): Promise<ProductRow> {
    // The listing has to exist. `BusinessService.get` throws its own
    // `not_found`, which the controller maps the same way.
    const business = await this.businesses.get(businessId);
    const context = await this.businesses.configContext(business.locationId);

    await this.assertWithinLimits(input, context);
    await this.assertUrl(input.url ?? null, context);
    await this.assertProductCategory(input.categoryId);

    const existing = await this.store.countForBusiness(businessId);
    const ceiling = await this.config.get('product.max_per_business', context);
    if (existing >= ceiling) {
      throw new ProductRejectedError(
        'too_many',
        `This business may hold at most ${ceiling} products.`,
      );
    }

    const slug = await this.uniqueSlug(businessId, input.name);
    const status = await this.statusForWrite('draft', context);
    // TASK-294: the combinations decide the product's price and stock when there are any.
    const variantPlan = await this.variants?.plan({
      productId: null,
      variantAxes: input.variantAxes,
      variants: input.variants,
      productStockStatus: input.stockStatus ?? 'in_stock',
    });
    const priceMinor = variantPlan?.priceMinor ?? input.priceMinor;
    // TASK-292: a new product is never live, so required fields wait for publishing.
    // TASK-296: a service's terms are judged against the price it will have.
    const specPlan = await this.types?.plan({
      productId: null,
      categoryId: input.categoryId ?? null,
      categoryChanged: true,
      productTypeId: input.productTypeId,
      specs: input.specs,
      forPublish: false,
      unitPricing: input.unitPricing,
      serviceTerms: input.serviceTerms,
      priceMinor: priceMinor ?? null,
      priceChanged: true,
    });

    const created = await this.dataSource.transaction(async (manager) => {
      const row = await this.store.insert(
        {
          businessId,
          slug,
          name: input.name,
          description: input.description ?? null,
          priceMinor: priceMinor == null ? null : String(priceMinor),
          currency: input.currency ?? (await this.config.get('locale.default_currency', context)),
          categoryId: input.categoryId ?? null,
          tags: input.tags === undefined ? [] : [...input.tags],
          images: [],
          stockStatus: variantPlan?.stockStatus ?? input.stockStatus ?? 'in_stock',
          url: input.url ?? null,
          status,
        },
        manager,
      );

      // Images are set after insert, because the ownership check needs the id
      // the row was just given: a media item is owned by `('product', id)`, and
      // there is no id to own it before the insert.
      const saved =
        input.images !== undefined && input.images.length > 0
          ? await (async () => {
              await this.assertImagesOwned(row.id, input.images ?? []);
              return (
                (await this.store.update(row.id, { images: [...(input.images ?? [])] }, manager)) ??
                row
              );
            })()
          : row;

      if (specPlan !== undefined) await this.types?.apply(manager, row.id, specPlan);
      if (variantPlan !== undefined) {
        await this.assertMediaOwned(row.id, variantPlan.imageIds);
        await this.variants?.apply(manager, row.id, variantPlan);
      }

      await this.recordChange(manager, actorId, PRODUCT_AUDIT_ACTIONS.create, saved, null, {
        businessId,
        name: saved.name,
        status: saved.status,
      });
      return saved;
    });

    await this.events.updated({
      productId: created.id,
      businessId,
      change: 'details',
      actorId,
    });
    return created;
  }

  /**
   * A product files under an active **product** category (`TAX-1`).
   *
   * The taxonomy holds a business tree and a product tree with the same names
   * and slugs, and the home page's category bands and `?category=` pages read
   * the product tree only. A product filed under the business "Food & Drink"
   * was on no band at all (TASK-257), so a business-kind id is refused here
   * rather than trusted to the dashboard's picker. A root that has kinds is
   * refused too (TASK-257b): products are filed on the most specific category.
   */
  private async assertProductCategory(categoryId: string | null | undefined): Promise<void> {
    if (categoryId == null) return;
    const category = await this.categories.get(categoryId).catch(() => undefined);
    if (category === undefined || category.status !== 'active' || category.kind !== 'product') {
      throw new ProductRejectedError(
        'unknown_category',
        'Choose one of the product categories for this product.',
      );
    }
    // TASK-257b: the most specific category. A root's "See all" page draws one
    // section per kind, so a product filed on a root that has kinds is on none.
    const kinds = await this.categories.list({ parentId: category.id, status: 'active' });
    if (kinds.length > 0) {
      throw new ProductRejectedError(
        'unknown_category',
        `Choose a more specific category than ${category.name}, such as ${kinds[0]?.name ?? 'one of its kinds'}.`,
      );
    }
  }

  /*
   * ------------------------------------------------------------------- update
   */

  /**
   * Edit a product.
   *
   * **No `featured` and no `status`.** Both have their own routes for the same
   * reason `businesses` refuses a rename in a `PATCH`: one is an entitlement a
   * plan sells and the other is a moderation decision, and accepting either
   * here would be that gate with nothing behind it. `ProductWriteSchema` is
   * `.strict()`, so a client that tries gets a 400 rather than a silent drop.
   */
  async update(
    productId: string,
    patch: ProductWrite,
    actorId: string | null,
  ): Promise<ProductRow> {
    const existing = await this.get(productId);
    const business = await this.businesses.get(existing.businessId);
    const context = await this.businesses.configContext(business.locationId);

    await this.assertWithinLimits(patch, context);
    if (patch.url !== undefined) await this.assertUrl(patch.url ?? null, context);
    if (patch.images !== undefined) await this.assertImagesOwned(productId, patch.images);
    // Only a *change* is checked: a product already filed under a category an
    // administrator has since disabled still saves its other fields.
    if (patch.categoryId != null && patch.categoryId !== existing.categoryId) {
      await this.assertProductCategory(patch.categoryId);
    }

    const row: Partial<ProductRow> = {};
    if (patch.description !== undefined) row.description = patch.description ?? null;
    if (patch.priceMinor !== undefined) {
      row.priceMinor = patch.priceMinor == null ? null : String(patch.priceMinor);
    }
    if (patch.currency !== undefined) row.currency = patch.currency;
    if (patch.categoryId !== undefined) row.categoryId = patch.categoryId ?? null;
    if (patch.tags !== undefined) row.tags = [...patch.tags];
    if (patch.images !== undefined) row.images = [...patch.images];
    if (patch.stockStatus !== undefined) row.stockStatus = patch.stockStatus;
    if (patch.url !== undefined) row.url = patch.url ?? null;

    if (patch.name !== undefined && patch.name !== existing.name) {
      row.name = patch.name;
      row.slug = await this.uniqueSlug(existing.businessId, patch.name, productId);
    }

    // Rule 4: an edit is content, so it goes back through the queue when the
    // posture asks for one. An archived product is not on sale and is left be.
    const status = await this.statusForWrite(existing.status, context);
    if (status !== existing.status) {
      row.status = status;
      // A product pulled back for review cannot stay in the paid pool, and the
      // database would refuse the pair anyway (`products_featured_check`).
      if (status !== 'active') row.featured = false;
    }

    // TASK-292: the type must stay offered for the category, and a write that
    // touches the answers of a live product must leave every required one filled.
    const categoryAfter =
      patch.categoryId === undefined ? existing.categoryId : (patch.categoryId ?? null);
    // TASK-296: a service's terms are part of what a live product must hold.
    const touchesSpecs =
      patch.productTypeId !== undefined ||
      patch.specs !== undefined ||
      patch.serviceTerms !== undefined;

    // TASK-294: with variants, the product's price and stock follow its combinations,
    // so an edit of either (or of the combinations) recomputes them.
    const touchesVariants = patch.variantAxes !== undefined || patch.variants !== undefined;
    const variantPlan =
      touchesVariants || patch.priceMinor !== undefined || patch.stockStatus !== undefined
        ? await this.variants?.plan({
            productId,
            variantAxes: patch.variantAxes,
            variants: patch.variants ?? (touchesVariants ? undefined : []),
            productStockStatus: patch.stockStatus ?? existing.stockStatus,
          })
        : undefined;

    // TASK-296: the price after the write, which a "starts at" or a range is judged against.
    const existingPrice = existing.priceMinor === null ? null : Number(existing.priceMinor);
    const priceAfter =
      variantPlan?.priceMinor ??
      (patch.priceMinor === undefined ? existingPrice : (patch.priceMinor ?? null));
    const priceChanged = priceAfter !== existingPrice;

    // TASK-293: the unit price rides the same plan, but never asks for the specs.
    const specPlan =
      touchesSpecs ||
      patch.unitPricing !== undefined ||
      priceChanged ||
      categoryAfter !== existing.categoryId
        ? await this.types?.plan({
            productId,
            categoryId: categoryAfter,
            categoryChanged: categoryAfter !== existing.categoryId,
            productTypeId: patch.productTypeId,
            specs: patch.specs,
            forPublish: touchesSpecs && status === 'active',
            unitPricing: patch.unitPricing,
            serviceTerms: patch.serviceTerms,
            priceMinor: priceAfter,
            priceChanged,
          })
        : undefined;

    if (variantPlan !== undefined) {
      await this.assertMediaOwned(productId, variantPlan.imageIds);
      if (variantPlan.priceMinor !== undefined) row.priceMinor = String(variantPlan.priceMinor);
      if (variantPlan.stockStatus !== undefined) row.stockStatus = variantPlan.stockStatus;
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      if (specPlan !== undefined) await this.types?.apply(manager, productId, specPlan);
      if (variantPlan !== undefined) await this.variants?.apply(manager, productId, variantPlan);
      // TASK-295: a live product moved to a type that requires permits must
      // already hold them, or the edit would publish it without them.
      if (specPlan?.typeChanged === true && (row.status ?? existing.status) === 'active') {
        await this.permits?.assertPublishable(productId, manager);
      }
      const saved = await this.store.update(productId, row, manager);
      if (saved !== undefined) {
        await this.recordChange(
          manager,
          actorId,
          PRODUCT_AUDIT_ACTIONS.update,
          saved,
          projectForAudit(existing),
          projectForAudit(saved),
        );
      }
      return saved;
    });
    if (updated === undefined) throw new ProductRejectedError('not_found', 'No such product.');

    await this.events.updated({
      productId,
      businessId: existing.businessId,
      change: patch.images === undefined ? 'details' : 'images',
      actorId,
    });
    return updated;
  }

  /*
   * ----------------------------------------------------------------- featured
   */

  /**
   * Buy or release a masonry placement (`masonry.featured.buy`).
   *
   * @param limit the ceiling the `can()` pipeline resolved for this account's
   * plan, read off the guard's own decision with `@Entitlement()`. `null` is an
   * unmetered grant. Ignored entirely when un-featuring, which is why the route
   * that clears the flag carries no `@Requires()`: a business whose plan lapsed
   * must still be able to take its own product out of the pool.
   */
  async setFeatured(
    productId: string,
    featured: boolean,
    limit: number | null,
    actorId: string | null,
  ): Promise<ProductRow> {
    const existing = await this.get(productId);

    if (featured && existing.status !== 'active') {
      throw new ProductRejectedError(
        'not_active',
        'Only a live product can be featured. Publish it first.',
      );
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      if (featured && limit !== null) {
        // Counted inside the transaction that sets the flag. Outside it, two
        // concurrent requests would both read "one below the limit".
        const current = await this.store.countFeatured(existing.businessId, productId, manager);
        if (current >= limit) {
          throw new ProductRejectedError(
            'too_many_featured',
            `This plan features at most ${limit} product${limit === 1 ? '' : 's'} at a time.`,
          );
        }
      }
      const saved = await this.store.update(productId, { featured }, manager);
      if (saved !== undefined) {
        await this.recordChange(
          manager,
          actorId,
          PRODUCT_AUDIT_ACTIONS.feature,
          saved,
          { featured: existing.featured },
          { featured: saved.featured },
        );
      }
      return saved;
    });

    if (updated === undefined) throw new ProductRejectedError('not_found', 'No such product.');
    await this.events.updated({
      productId,
      businessId: existing.businessId,
      change: 'featured',
      actorId,
    });
    return updated;
  }

  /*
   * ------------------------------------------------------------------- status
   */

  /**
   * Move a product through its lifecycle.
   *
   * The dashboard reaches `draft`, `active` and `archived`; `pending`,
   * `rejected` and the note are an administrator's, through
   * `AdminProductsController`, which audits the decision in its own
   * transaction.
   */
  async setStatus(
    productId: string,
    status: ProductStatus,
    actorId: string | null,
    options: { byAdmin?: boolean; note?: string | null; manager?: EntityManager } = {},
  ): Promise<ProductRow> {
    const existing = await this.get(productId);
    // TASK-292: no product goes live while a required specification is empty.
    if (status === 'active') await this.types?.assertPublishable(productId, options.manager);
    // TASK-295: nor while a required permit is not approved, or has expired (`permit_required`).
    if (status === 'active') await this.permits?.assertPublishable(productId, options.manager);

    const patch: Partial<ProductRow> = { status };
    // Property 2 of the migration, applied before the database has to: a
    // product leaving `active` leaves the featured pool with it.
    if (status !== 'active') patch.featured = false;
    if (options.note !== undefined) patch.moderationNote = options.note;

    const write = async (manager: EntityManager): Promise<ProductRow | undefined> => {
      const saved = await this.store.update(productId, patch, manager);
      /*
       * Not on the admin path, deliberately: `AdminProductsController.decide`
       * writes its own `product.moderation.decide` row in this same
       * transaction, carrying the note and the featured flag the decision also
       * moved. Two rows for one decision would make the log read as two
       * events, and the richer of the two is the moderation one.
       */
      if (saved !== undefined && options.byAdmin !== true) {
        await this.recordChange(
          manager,
          actorId,
          PRODUCT_AUDIT_ACTIONS.status,
          saved,
          { status: existing.status, featured: existing.featured },
          { status: saved.status, featured: saved.featured },
        );
      }
      return saved;
    };

    const updated =
      options.manager === undefined
        ? await this.dataSource.transaction(write)
        : await write(options.manager);
    if (updated === undefined) throw new ProductRejectedError('not_found', 'No such product.');

    await this.events.updated({
      productId,
      businessId: existing.businessId,
      change: 'status',
      actorId,
      ...(options.byAdmin === true ? { byAdmin: true } : {}),
    });
    return updated;
  }

  /*
   * ------------------------------------------------------------------- guards
   */

  /** The lengths and counts that are `config` rows rather than schema. */
  private async assertWithinLimits(input: ProductWrite, context: ConfigContext): Promise<void> {
    const [maxName, maxDescription, maxTags, maxImages] = await Promise.all([
      this.config.get('product.name_max_length', context),
      this.config.get('product.description_max_length', context),
      this.config.get('product.max_tags', context),
      this.config.get('media.max_images_per_entity', context),
    ]);

    if (input.name !== undefined && input.name.length > maxName) {
      throw new ProductRejectedError(
        'too_long',
        `A product name may be at most ${maxName} characters.`,
      );
    }
    if (typeof input.description === 'string' && input.description.length > maxDescription) {
      throw new ProductRejectedError(
        'too_long',
        `A product description may be at most ${maxDescription} characters.`,
      );
    }
    if (input.tags !== undefined && input.tags.length > maxTags) {
      throw new ProductRejectedError('too_many', `A product may carry at most ${maxTags} tags.`);
    }
    if (input.images !== undefined && input.images.length > maxImages) {
      throw new ProductRejectedError(
        'too_many',
        `A product may carry at most ${maxImages} images.`,
      );
    }
  }

  /** Feature map §6's URL moderation, applied on every write of the field. */
  private async assertUrl(url: string | null, context: ConfigContext): Promise<void> {
    if (url === null) return;
    const policy = await this.config.get('product.url_policy', context);
    if (!isProductUrlAllowed(url, policy)) {
      throw new ProductRejectedError(
        'blocked_url',
        'That link is not one a product may point at. Use an https address on an allowed host.',
      );
    }
  }

  /**
   * Rule 2: every image id belongs to this product.
   *
   * Asked through `MEDIA_LOOKUP`, the narrow port, so this module never reads
   * the `media` table — CLAUDE.md's module rule.
   */
  private async assertImagesOwned(productId: string, images: readonly string[]): Promise<void> {
    if (images.length === 0) return;

    const owned = new Set(await this.media.mediaIdsFor(PRODUCT_OWNER_TYPE, productId));
    const stray = images.find((id) => !owned.has(id));
    if (stray !== undefined) {
      throw new ProductRejectedError(
        'unknown_image',
        'Every image must be one uploaded to this product.',
      );
    }
    if (new Set(images).size !== images.length) {
      throw new ProductRejectedError('unknown_image', 'The same image is listed twice.');
    }
  }

  /**
   * TASK-294 · every photo an option or a combination names is one uploaded to
   * this product. Unlike {@link assertImagesOwned} a photo may repeat: the Navy
   * option and each Navy size show the same one.
   */
  private async assertMediaOwned(productId: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    const owned = new Set(await this.media.mediaIdsFor(PRODUCT_OWNER_TYPE, productId));
    if (ids.some((id) => !owned.has(id))) {
      throw new ProductRejectedError(
        'unknown_image',
        'Every variant photo must be one uploaded to this product.',
      );
    }
  }

  /**
   * Where a write lands, given the moderation posture.
   *
   * `archived` never moves: it is not on sale, so there is nothing to review.
   * `rejected` does — an owner editing a rejected product is resubmitting it.
   */
  private async statusForWrite(
    current: ProductStatus,
    context: ConfigContext,
  ): Promise<ProductStatus> {
    if (current === 'archived') return current;
    const required = await this.config.get('product.review_required', context);
    if (!required) return current === 'pending' ? 'draft' : current;
    return 'pending';
  }

  /**
   * A slug unique within the business.
   *
   * Numbered rather than randomised, exactly as `BusinessService.uniqueSlug`
   * does: `house-blend-2` is a URL a person can read out and a support agent
   * can recognise, and a random suffix is neither.
   */
  private async uniqueSlug(businessId: string, name: string, exceptId?: string): Promise<string> {
    const base = slugifyProduct(name);
    let candidate = base;

    for (let suffix = 2; suffix < 1_000; suffix += 1) {
      // oxlint-disable-next-line no-await-in-loop -- each attempt depends on the last
      if (!(await this.store.slugTaken(businessId, candidate, exceptId))) return candidate;
      candidate = `${base}-${suffix}`;
    }
    throw new ProductRejectedError('slug_taken', 'That product name is already in use here.');
  }
}

/**
 * A product name as a URL segment.
 *
 * Its own copy of `slugify` rather than an import from `listing/`: a slug rule
 * is not a service interface, and the two are free to diverge — a product slug
 * has a shorter life and a narrower uniqueness scope than a listing's. The
 * fallback matters more here than there, because a catalogue full of
 * emoji-named items is a real thing: a name that folds to nothing becomes
 * `product`, and the numbering above makes it unique.
 */
export function slugifyProduct(value: string): string {
  const folded = value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/['’]+/gu, '')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');

  return folded.length === 0 ? 'product' : folded.slice(0, 120);
}

/**
 * The fields a product's audit rows carry.
 *
 * A projection rather than the whole row for the reason the listing's own
 * `projectForAudit` gives: the log is read by people, and `images` as a list of
 * uuids beside a 20 000-character description makes the two fields somebody
 * actually changed impossible to find. The counts are here because "they added
 * three photos" is the useful form of that fact.
 */
function projectForAudit(row: ProductRow): Record<string, unknown> {
  return {
    name: row.name,
    slug: row.slug,
    priceMinor: row.priceMinor,
    currency: row.currency,
    categoryId: row.categoryId,
    stockStatus: row.stockStatus,
    url: row.url,
    status: row.status,
    featured: row.featured,
    tagCount: row.tags.length,
    imageCount: row.images.length,
  };
}
