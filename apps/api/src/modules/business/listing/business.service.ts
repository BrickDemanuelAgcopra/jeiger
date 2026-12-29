/**
 * The listing itself — `BIZ-1`, and the create half of `BIZ-2`.
 *
 * Everything a business page shows and an owner edits: name, slug,
 * description, specialties, history, meet-the-owner, address, pin, service
 * area, contact, price level, years in business, categories, attributes,
 * highlights and status.
 *
 * **Every length and limit is a `ConfigStore` read.** `business.slug_max_length`,
 * `business.description_max_length`, `business.specialties_max`,
 * `catalog.max_categories_per_business`, `business.max_attributes_per_business`
 * and `business.highlight_keys` — CLAUDE.md is explicit that product rules live
 * in the `config` table and never as constants. The DTO's own `@MaxLength` is a
 * ceiling against a scripted write, not the rule.
 *
 * **Highlights are validated against a vocabulary that ships empty.** Feature
 * map §7 gives the Super Admin "highlight definitions" and names not one, so
 * `business.highlight_keys` defaults to `[]` and nothing is selectable until an
 * administrator writes the list. That is the honest placeholder: the column,
 * the `@Requires('highlights')` gate and the editor are real; the vocabulary is
 * theirs.
 *
 * **The pin is validated three ways.** Out of range and Null Island are the
 * pure `validateBusinessCoordinates`; "inside the location it claims" needs
 * PostGIS and is asked of `LocationService.containing`, which is an exported
 * service interface rather than a table read.
 *
 * **Nothing here decides who may call it.** The controller's
 * `@RequiresPermission('permission.business.edit', { scopeParam })` does, and
 * the admin routes add `@AdminOnly()`. A service that also checked would be a
 * second opinion about authorisation, which is how the two come to disagree.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, type EntityManager } from 'typeorm';
import {
  declaredAttributeKeys,
  isSupportedTimezone,
  validateAttributeValue,
  validateBusinessCoordinates,
  type AttributeWithOptions,
  type BusinessStatus,
  type BusinessWrite,
  type ConfigContext,
  type Coordinates,
  type HighlightOptions,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { AttributeService } from '../../taxonomy/attributes/attribute.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { BUSINESS_AUDIT_ACTIONS, BUSINESS_ENTITY_TYPES } from '../business.constants.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessStore, type BusinessSubject } from '../business.store.js';
import type { BusinessRow } from '../entities/business.entity.js';
import { zoneOfPin } from './zone-of-pin.js';

/** A refusal the caller can act on. Mapped to a 400/404/409 by the controller. */
export class BusinessRejectedError extends Error {
  constructor(
    readonly reason:
      | 'not_found'
      | 'slug_taken'
      | 'too_long'
      | 'too_many'
      | 'unknown_category'
      | 'unknown_attribute'
      | 'invalid_attribute'
      | 'unknown_highlight'
      | 'invalid_coordinates'
      | 'no_primary_category',
    message: string,
  ) {
    super(message);
    this.name = 'BusinessRejectedError';
  }
}

/** A listing with the two things the row does not hold. */
export interface BusinessAggregate {
  readonly row: BusinessRow;
  readonly coordinates: Coordinates | null;
  readonly categories: readonly { categoryId: string; isPrimary: boolean }[];
  readonly attributes: readonly { attributeId: string; value: unknown }[];
}

export interface CreateBusinessInput extends BusinessWrite {
  readonly name: string;
  readonly categoryIds: readonly string[];
  readonly ownerUserId?: string | null;
  readonly status?: BusinessStatus;
}

@Injectable()
export class BusinessService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly config: ConfigStore,
    private readonly categories: CategoryService,
    private readonly attributes: AttributeService,
    private readonly locations: LocationService,
    private readonly audit: AuditService,
    private readonly events: BusinessEvents,
  ) {}

  /*
   * -------------------------------------------------------------------- reads
   */

  async get(id: string): Promise<BusinessRow> {
    const row = await this.store.findById(id);
    if (row === undefined) throw new BusinessRejectedError('not_found', 'No such business.');
    return row;
  }

  /**
   * `/businesses/:idOrSlug` — one route for both, because a listing's public
   * URL is its slug and every internal reference is its id, and forcing a
   * client to know which it holds would put the branch in every caller.
   */
  async getByIdOrSlug(idOrSlug: string): Promise<BusinessRow> {
    const row = isUuid(idOrSlug)
      ? await this.store.findById(idOrSlug)
      : await this.store.findBySlug(idOrSlug);
    if (row === undefined) throw new BusinessRejectedError('not_found', 'No such business.');
    return row;
  }

  async aggregate(row: BusinessRow): Promise<BusinessAggregate> {
    const [coordinates, categories, attributes] = await Promise.all([
      this.store.coordinatesOf(row.id),
      this.store.categoriesOf(row.id),
      this.store.attributesOf(row.id),
    ]);

    return {
      row,
      coordinates,
      categories: categories.map((c) => ({ categoryId: c.categoryId, isPrimary: c.isPrimary })),
      attributes: attributes.map((a) => ({ attributeId: a.attributeId, value: a.value })),
    };
  }

  /**
   * TASK-296 · the taxonomy attribute keys this listing declares — the
   * `attributeKeys` `resolveBusinessActions` is given, by the same contracts
   * rule (`declaredAttributeKeys`: a truthy answer, not merely a row) — so a
   * service's Book is offered exactly where the listing's own Book button is.
   */
  async declaredAttributeKeys(businessId: string): Promise<readonly string[]> {
    const [answers, groups] = await Promise.all([
      this.store.attributesOf(businessId),
      this.attributes.tree({ status: 'active' }),
    ]);
    const keysById = new Map(
      groups.flatMap((group) =>
        group.attributes.map((attribute) => [attribute.id, attribute.key] as const),
      ),
    );
    return declaredAttributeKeys(
      { attributes: answers.map((a) => ({ attributeId: a.attributeId, value: a.value })) },
      keysById,
    );
  }

  /** What `BusinessCategoryContextGuard` reads to fill `request.categoryIds`. */
  async categoryIdsOf(businessId: string): Promise<string[]> {
    return this.store.categoryIdsOf(businessId);
  }

  /** Owner and categories in one read, for the subject guard (ADR-176). */
  async subjectOf(businessId: string): Promise<BusinessSubject | undefined> {
    return this.store.subjectOf(businessId);
  }

  /*
   * ------------------------------------------------------------------- create
   */

  /**
   * Create a listing.
   *
   * Reached from the submission queue (`add` approved) and from an
   * administrator creating one directly; there is no self-serve `POST
   * /businesses`, because feature map §8 puts a submission queue in front of
   * every new listing and a second door would be a way past it.
   */
  async create(
    input: CreateBusinessInput,
    actorId: string | null,
    manager?: EntityManager,
  ): Promise<BusinessRow> {
    const context = await this.configContext(input.locationId ?? null);
    await this.assertLengths(input, context);
    if (input.coordinates != null)
      await this.assertCoordinates(input.coordinates, input.locationId);
    const place = await this.placeOf(input);

    const categories = await this.resolveCategories(input.categoryIds, context);
    const slug = await this.uniqueSlug(input.name, undefined, context, manager);

    const run = async (entityManager: EntityManager): Promise<BusinessRow> => {
      const row = await this.store.insert(
        {
          slug,
          name: input.name,
          description: input.description ?? null,
          specialties: input.specialties === undefined ? [] : [...input.specialties],
          history: input.history ?? null,
          meetTheOwner: input.meetTheOwner ?? null,
          address: input.address ?? null,
          locationId: place.locationId,
          ...(place.timezone === null ? {} : { timezone: place.timezone }),
          phone: input.phone ?? null,
          website: input.website ?? null,
          email: input.email ?? null,
          priceLevel: input.priceLevel ?? null,
          yearsInBusiness: input.yearsInBusiness ?? null,
          ownerUserId: input.ownerUserId ?? null,
          status: input.status ?? 'draft',
          ...(input.ownerUserId == null ? {} : { claimedAt: new Date() }),
        },
        input.coordinates ?? null,
        entityManager,
      );

      await this.store.setCategories(row.id, categories, entityManager);
      return row;
    };

    const created =
      manager === undefined ? await this.dataSource.transaction(run) : await run(manager);

    await this.events.updated({ businessId: created.id, change: 'listing', actorId });
    return created;
  }

  /**
   * Where a new listing is, and the clock it keeps (TASK-253, `GEO-2`).
   *
   * An `add` carries a pin and, unless the form matched a city, no location —
   * and every add while prod's geocoder is `none` matched none — so the
   * listing had no zone: its hours and its venue read "Availability not
   * stated" until the owner happened on the Hours page. A missing location is
   * the narrowest one whose boundary holds the pin; the zone column is set
   * from the pin only when that location cannot answer one, because a
   * location's own zone is exact and the pin's lookup is not at a border.
   */
  private async placeOf(
    input: CreateBusinessInput,
  ): Promise<{ locationId: string | null; timezone: string | null }> {
    const pin = input.coordinates ?? null;
    let location: { id: string; timezone: string | null } | undefined;
    if (input.locationId != null) {
      location = await this.locations.get(input.locationId).catch(() => undefined);
    } else if (pin !== null) {
      location = await this.locations.containing(pin).catch(() => undefined);
    }
    const locationId = input.locationId ?? location?.id ?? null;
    const locationZone =
      location?.timezone != null && isSupportedTimezone(location.timezone)
        ? location.timezone
        : null;
    return {
      locationId,
      timezone: locationZone === null && pin !== null ? zoneOfPin(pin) : null,
    };
  }

  /*
   * ------------------------------------------------------------------- update
   */

  /**
   * `BIZ-1`'s edit, a section at a time.
   *
   * **The name is not renamed here.** Feature map §7 puts "Approve name
   * changes" in the Super Admin column, so a rename goes through the
   * `name_change` submission queue — see `SubmissionService`. Accepting a
   * `name` in this patch would be that approval step with no approval in it.
   */
  async update(
    businessId: string,
    patch: Omit<BusinessWrite, 'name'>,
    actorId: string | null,
  ): Promise<BusinessRow> {
    const existing = await this.get(businessId);
    const locationId = patch.locationId === undefined ? existing.locationId : patch.locationId;
    const context = await this.configContext(locationId ?? null);

    await this.assertLengths(patch, context);
    if (patch.coordinates != null) await this.assertCoordinates(patch.coordinates, locationId);

    const row: Partial<BusinessRow> = {};
    if (patch.description !== undefined) row.description = patch.description ?? null;
    if (patch.specialties !== undefined) row.specialties = [...patch.specialties];
    if (patch.history !== undefined) row.history = patch.history ?? null;
    if (patch.meetTheOwner !== undefined) row.meetTheOwner = patch.meetTheOwner ?? null;
    if (patch.address !== undefined) row.address = patch.address ?? null;
    if (patch.locationId !== undefined) row.locationId = patch.locationId ?? null;
    if (patch.phone !== undefined) row.phone = patch.phone ?? null;
    if (patch.website !== undefined) row.website = patch.website ?? null;
    if (patch.email !== undefined) row.email = patch.email ?? null;
    if (patch.priceLevel !== undefined) row.priceLevel = patch.priceLevel ?? null;
    if (patch.yearsInBusiness !== undefined) row.yearsInBusiness = patch.yearsInBusiness ?? null;

    const updated = await this.dataSource.transaction(async (manager) => {
      const saved = await this.store.update(businessId, row, manager);
      if (patch.coordinates !== undefined) {
        await this.store.setCoordinates(businessId, patch.coordinates ?? null, manager);
      }

      /*
       * Recorded here rather than by the caller, so the row is written whoever
       * made the edit — a team member through the dashboard or an
       * administrator through `updateAsAdmin`. The previous arrangement audited
       * only the admin path, which meant the business activity log
       * `TASK-033` renders would have shown every change except the ones the
       * business itself made.
       */
      if (saved !== undefined) {
        await this.audit.record(
          {
            actorId,
            action: BUSINESS_AUDIT_ACTIONS.listingUpdate,
            entityType: BUSINESS_ENTITY_TYPES.business,
            entityId: businessId,
            before: projectForAudit(existing),
            after: projectForAudit(saved),
          },
          manager,
        );
      }
      return saved;
    });

    if (updated === undefined) throw new BusinessRejectedError('not_found', 'No such business.');
    await this.events.updated({ businessId, change: 'listing', actorId });
    return updated;
  }

  /** The rename an approved `name_change` submission performs. */
  async rename(businessId: string, name: string, actorId: string | null): Promise<BusinessRow> {
    const existing = await this.get(businessId);
    const context = await this.configContext(existing.locationId);
    const slug = await this.uniqueSlug(name, businessId, context);

    const updated = await this.store.update(businessId, { name, slug });
    if (updated === undefined) throw new BusinessRejectedError('not_found', 'No such business.');

    await this.events.updated({ businessId, change: 'listing', actorId, byAdmin: true });
    return updated;
  }

  /**
   * The §40 console's status column, audited inside its own transaction.
   *
   * `suspended` is a Trust & Safety action P25 will call this from; `removed`
   * is what a duplicate merge leaves behind. Neither deletes the row, because
   * the reviews, products and bookings hanging off it in later prompts have to
   * keep resolving.
   */
  async setStatus(
    businessId: string,
    status: BusinessStatus,
    actorId: string,
    note?: string,
  ): Promise<BusinessRow> {
    const existing = await this.get(businessId);

    const updated = await this.dataSource.transaction(async (manager) => {
      const saved = await this.store.update(businessId, { status }, manager);
      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.statusChange,
          entityType: BUSINESS_ENTITY_TYPES.business,
          entityId: businessId,
          before: { status: existing.status },
          after: { status, ...(note === undefined ? {} : { note }) },
        },
        manager,
      );
      return saved;
    });

    if (updated === undefined) throw new BusinessRejectedError('not_found', 'No such business.');
    await this.events.updated({ businessId, change: 'status', actorId, byAdmin: true });
    return updated;
  }

  /**
   * An administrator editing somebody else's listing — the same patch.
   *
   * It no longer records the audit row itself: `update` does that inside the
   * transaction that makes the change, which is what CLAUDE.md asks for and
   * what a record written afterwards could never guarantee. Keeping both would
   * have put two rows in the log for one admin edit.
   */
  async updateAsAdmin(
    businessId: string,
    patch: Omit<BusinessWrite, 'name'>,
    actorId: string,
  ): Promise<BusinessRow> {
    return this.update(businessId, patch, actorId);
  }

  /*
   * --------------------------------------------------------------- categories
   */

  async setCategories(
    businessId: string,
    categoryIds: readonly string[],
    primaryCategoryId: string,
    actorId: string | null,
  ): Promise<void> {
    const existing = await this.get(businessId);
    const context = await this.configContext(existing.locationId);

    if (!categoryIds.includes(primaryCategoryId)) {
      throw new BusinessRejectedError(
        'no_primary_category',
        'The primary category must be one of the listing’s categories.',
      );
    }

    const resolved = await this.resolveCategories(categoryIds, context, primaryCategoryId);
    const before = await this.store.categoriesOf(businessId);

    await this.dataSource.transaction(async (manager) => {
      await this.store.setCategories(businessId, resolved, manager);
      await this.recordChange(
        manager,
        actorId,
        BUSINESS_AUDIT_ACTIONS.categoriesSet,
        businessId,
        {
          categories: before.map((row) => ({
            categoryId: row.categoryId,
            isPrimary: row.isPrimary,
          })),
        },
        {
          categories: resolved.map((row) => ({
            categoryId: row.categoryId,
            isPrimary: row.isPrimary,
          })),
        },
      );
    });

    await this.events.updated({ businessId, change: 'categories', actorId });
  }

  /*
   * --------------------------------------------------------------- attributes
   */

  /**
   * Write one attribute answer.
   *
   * Validated against the live catalogue rather than against a schema: `TAX-3`
   * lets an administrator add an attribute at runtime, so the shape of a legal
   * answer is only known once the row is in hand. `validateAttributeValue` in
   * `@jeiger/contracts` is the rule; this is the lookup and the limit.
   */
  async putAttribute(
    businessId: string,
    attributeId: string,
    value: unknown,
    actorId: string | null,
  ): Promise<void> {
    const existing = await this.get(businessId);
    const context = await this.configContext(existing.locationId);

    const attribute = await this.findAttribute(attributeId);
    if (attribute === undefined) {
      throw new BusinessRejectedError('unknown_attribute', 'No such attribute.');
    }

    const rejection = validateAttributeValue(attribute, value);
    if (rejection !== null) {
      throw new BusinessRejectedError(
        'invalid_attribute',
        `That is not a valid answer for "${attribute.label}" (${rejection}).`,
      );
    }

    const max = await this.config.get('business.max_attributes_per_business', context);
    const held = await this.store.countAttributes(businessId);
    const existingAnswer = (await this.store.attributesOf(businessId)).some(
      (row) => row.attributeId === attributeId,
    );
    if (!existingAnswer && held >= max) {
      throw new BusinessRejectedError(
        'too_many',
        `A listing may hold at most ${max} attribute answers.`,
      );
    }

    const previous = (await this.store.attributesOf(businessId)).find(
      (row) => row.attributeId === attributeId,
    );

    await this.dataSource.transaction(async (manager) => {
      await this.store.putAttribute(businessId, attributeId, value, manager);
      await this.recordChange(
        manager,
        actorId,
        BUSINESS_AUDIT_ACTIONS.attributeSet,
        businessId,
        previous === undefined ? null : { attributeId, value: previous.value },
        { attributeId, value },
      );
    });

    await this.events.updated({ businessId, change: 'attributes', actorId });
  }

  async removeAttribute(
    businessId: string,
    attributeId: string,
    actorId: string | null,
  ): Promise<void> {
    const previous = (await this.store.attributesOf(businessId)).find(
      (row) => row.attributeId === attributeId,
    );

    const removed = await this.dataSource.transaction(async (manager) => {
      const gone = await this.store.deleteAttribute(businessId, attributeId, manager);
      if (gone) {
        await this.recordChange(
          manager,
          actorId,
          BUSINESS_AUDIT_ACTIONS.attributeRemove,
          businessId,
          previous === undefined ? null : { attributeId, value: previous.value },
          null,
        );
      }
      return gone;
    });

    if (!removed) {
      throw new BusinessRejectedError('unknown_attribute', 'That attribute is not answered.');
    }
    await this.events.updated({ businessId, change: 'attributes', actorId });
  }

  /*
   * --------------------------------------------------------------- highlights
   */

  /**
   * TASK-325 · what a listing may choose its highlights from, and what it
   * holds. The vocabulary is resolved where the listing is, as the write
   * resolves it. Not gated by a plan: reading the choices is how somebody
   * learns what the upgrade would let them say.
   */
  async highlightOptions(businessId: string): Promise<HighlightOptions> {
    const existing = await this.get(businessId);
    const context = await this.configContext(existing.locationId);
    return {
      options: [...(await this.config.get('business.highlight_keys', context))],
      selected: [...existing.highlights],
    };
  }

  /**
   * Feature map §7's "Select highlights", gated by `@Requires('highlights')` at
   * the controller.
   *
   * The vocabulary is `business.highlight_keys`, which ships **empty** — so
   * until an administrator defines it, the only legal write is the empty list.
   * That is the placeholder working rather than a stub: the gate is enforced,
   * the column exists, and nothing was invented.
   */
  async setHighlights(
    businessId: string,
    highlights: readonly string[],
    actorId: string | null,
  ): Promise<string[]> {
    const existing = await this.get(businessId);
    const context = await this.configContext(existing.locationId);
    const vocabulary = new Set(await this.config.get('business.highlight_keys', context));

    for (const key of highlights) {
      if (!vocabulary.has(key)) {
        throw new BusinessRejectedError(
          'unknown_highlight',
          vocabulary.size === 0
            ? 'No highlights are defined on this platform yet.'
            : `"${key}" is not a defined highlight.`,
        );
      }
    }

    const unique = [...new Set(highlights)];

    await this.dataSource.transaction(async (manager) => {
      await this.store.update(businessId, { highlights: unique }, manager);
      await this.recordChange(
        manager,
        actorId,
        BUSINESS_AUDIT_ACTIONS.highlightsSet,
        businessId,
        { highlights: existing.highlights },
        { highlights: unique },
      );
    });

    await this.events.updated({ businessId, change: 'highlights', actorId });
    return unique;
  }

  /*
   * ------------------------------------------------------------------ helpers
   */

  /**
   * The config scope this listing resolves rules at.
   *
   * A listing's country, so `business.hot_and_new_days` and
   * `business.duplicate_thresholds` can differ by market — which is what their
   * `region` scope in the catalogue means. Resolved from the `locations` row
   * through `LocationService`, never from a caller-supplied field.
   */
  /**
   * One `admin_audit` row for a listing change, inside the caller's
   * transaction.
   *
   * A thin wrapper rather than a call at each site because every one of them
   * writes the same three fields — the entity is always this listing, so what
   * varies is the verb and the two states. `manager` is required rather than
   * optional: an audit row that could commit while its change rolled back is
   * exactly what CLAUDE.md's "inside its own transaction" rules out, and making
   * it optional is how that happens by accident.
   */
  private async recordChange(
    manager: EntityManager,
    actorId: string | null,
    action: string,
    businessId: string,
    before: unknown,
    after: unknown,
  ): Promise<void> {
    await this.audit.record(
      {
        actorId,
        action,
        entityType: BUSINESS_ENTITY_TYPES.business,
        entityId: businessId,
        before,
        after,
      },
      manager,
    );
  }

  async configContext(locationId: string | null): Promise<ConfigContext> {
    if (locationId === null) return {};
    try {
      const ancestors = await this.locations.ancestors(locationId);
      const country = ancestors.find((node) => node.kind === 'country');
      return country?.code == null ? {} : { region: country.code };
    } catch {
      return {};
    }
  }

  private async assertLengths(
    input: Partial<BusinessWrite>,
    context: ConfigContext,
  ): Promise<void> {
    const [maxDescription, maxSpecialties] = await Promise.all([
      this.config.get('business.description_max_length', context),
      this.config.get('business.specialties_max', context),
    ]);

    for (const [field, value] of [
      ['description', input.description],
      ['history', input.history],
      ['the owner biography', input.meetTheOwner?.bio],
    ] as const) {
      if (typeof value === 'string' && value.length > maxDescription) {
        throw new BusinessRejectedError(
          'too_long',
          `The ${field} may be at most ${maxDescription} characters.`,
        );
      }
    }

    if (input.specialties !== undefined && input.specialties.length > maxSpecialties) {
      throw new BusinessRejectedError(
        'too_many',
        `A listing may name at most ${maxSpecialties} specialties.`,
      );
    }
  }

  /**
   * Feature map §8's "coordinate validation", both halves.
   *
   * The pure one refuses a pin off the earth or on Null Island; the PostGIS one
   * refuses a pin outside the location the listing claims to be in — a shop
   * filed under Manchester with a pin in Lisbon is a mistake somebody should
   * hear about before it reaches a "near me" search.
   *
   * A location with **no boundary** cannot answer, and does not refuse: P15
   * imports centroids long before polygons, and rejecting every listing in a
   * city whose boundary has not been uploaded would make the platform
   * unusable in exactly the markets it is opening in.
   */
  private async assertCoordinates(
    coordinates: Coordinates,
    locationId: string | null | undefined,
  ): Promise<void> {
    const rejection = validateBusinessCoordinates(coordinates);
    if (rejection !== null) {
      throw new BusinessRejectedError(
        'invalid_coordinates',
        rejection === 'null_island'
          ? 'That map pin is at (0, 0), which usually means the map never loaded.'
          : 'That map pin is not a point on the earth.',
      );
    }

    if (locationId == null) return;

    const containing = await this.locations.containing(coordinates);
    if (containing === undefined) return;

    const ancestors = await this.locations.ancestors(containing.id);
    if (ancestors.some((node) => node.id === locationId)) return;
    if (containing.id === locationId) return;

    throw new BusinessRejectedError(
      'invalid_coordinates',
      'That map pin is not inside the location this listing is filed under.',
    );
  }

  /** Check every category exists and is active, and apply the platform limit. */
  private async resolveCategories(
    categoryIds: readonly string[],
    context: ConfigContext,
    primaryCategoryId?: string,
  ): Promise<{ categoryId: string; isPrimary: boolean }[]> {
    const unique = [...new Set(categoryIds)];
    if (unique.length === 0) {
      throw new BusinessRejectedError('no_primary_category', 'A listing names a category.');
    }

    const max = await this.config.get('catalog.max_categories_per_business', context);
    if (unique.length > max) {
      throw new BusinessRejectedError(
        'too_many',
        `A listing may be filed under at most ${max} categories.`,
      );
    }

    for (const categoryId of unique) {
      // Sequential: the list is at most `max` long, and a failure names the one
      // category that is wrong rather than the first of several rejections.
      // oxlint-disable-next-line no-await-in-loop
      const category = await this.categories.get(categoryId).catch(() => undefined);
      if (category === undefined || category.status !== 'active') {
        throw new BusinessRejectedError('unknown_category', `No active category ${categoryId}.`);
      }
    }

    const primary = primaryCategoryId ?? unique[0];
    return unique.map((categoryId) => ({ categoryId, isPrimary: categoryId === primary }));
  }

  /** One attribute with its options, from the live catalogue. */
  private async findAttribute(attributeId: string): Promise<AttributeWithOptions | undefined> {
    const groups = await this.attributes.tree({ status: 'active' });
    for (const group of groups) {
      const found = group.attributes.find((attribute) => attribute.id === attributeId);
      if (found !== undefined) return found;
    }
    return undefined;
  }

  /**
   * A slug that is free, derived from the name.
   *
   * A numeric suffix on a collision rather than a random one: "joes-bakery-2"
   * is a URL a person can read and a support agent can recognise, and a second
   * "Joe's Bakery" in another city is a normal thing rather than an error. The
   * loop is bounded — a name that cannot be made unique in a hundred tries is a
   * name the caller should be told about.
   */
  private async uniqueSlug(
    name: string,
    exceptId: string | undefined,
    context: ConfigContext,
    manager?: EntityManager,
  ): Promise<string> {
    const maxLength = await this.config.get('business.slug_max_length', context);
    const base = slugify(name).slice(0, maxLength) || 'business';

    for (let suffix = 0; suffix < 100; suffix += 1) {
      const candidate = suffix === 0 ? base : `${base.slice(0, maxLength - 4)}-${suffix + 1}`;
      // Sequential by nature: each candidate depends on the previous answer.
      // oxlint-disable-next-line no-await-in-loop
      if (!(await this.store.slugTaken(candidate, exceptId, manager))) return candidate;
    }

    throw new BusinessRejectedError(
      'slug_taken',
      'That name is already taken too many times to derive a URL from.',
    );
  }
}

/** Lower case, unaccented, hyphenated — the same shape `TAX-1`'s slugs have. */
export function slugify(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/['’]+/gu, '')
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function isUuid(value: string): boolean {
  return UUID.test(value);
}

/**
 * What an admin edit records.
 *
 * Not the whole row: `admin_audit` is append-only and read by people, and a
 * diff of forty columns hides the two that changed. These are the fields §7
 * puts under "Moderate".
 */
function projectForAudit(row: BusinessRow): Record<string, unknown> {
  return {
    name: row.name,
    slug: row.slug,
    description: row.description,
    specialties: row.specialties,
    address: row.address,
    phone: row.phone,
    website: row.website,
    email: row.email,
    priceLevel: row.priceLevel,
    status: row.status,
  };
}
