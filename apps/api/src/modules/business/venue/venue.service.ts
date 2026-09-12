/**
 * `BIZ-4` — the venue-capable flag, its capacity, its pricing, its booking
 * availability, and the search an event form runs over all of it (`EVT-4`).
 *
 * ## Per-category eligibility, in both directions
 *
 * Feature map §7 puts "Venue eligibility per category" in the Super Admin
 * column: a hotel, a restaurant or a bar may host an event; a dentist may not.
 * Nothing in this module knows what a hotel is, and that is the point — the
 * rule is `category_feature_eligibility` rows against `venue.book`, written by
 * an administrator, evaluated by `TAX-4`'s pure `evaluateCategoryEligibility`.
 *
 * It is enforced at **both** ends, and they are genuinely different questions:
 *
 * - **Writing the capability.** `PATCH /businesses/:businessId/venue` carries
 *   `@Requires('venue.book')`, and `BusinessCategoryContextGuard` has already
 *   put the listing's categories on the request — so PDD §6 step 3 refuses the
 *   write with `reason: 'mode'` for a category that may not be a venue. No code
 *   here checks anything.
 * - **Reading the search.** A listing that was marked venue-capable *before* an
 *   administrator wrote the rule is still flagged in the database, and it must
 *   not appear in an event form. So `search` filters its results through
 *   `ModeEligibilityRegistry.eligible('venue.book', { categoryIds })` — PDD §6
 *   step 3 itself, asked directly.
 *
 * **The registry, and emphatically not `CategoryEligibilityService`.**
 * `TaxonomyModule` states in its own header that it deliberately does not
 * export that service, because "a module that could read
 * `category_feature_eligibility` would end up branching on a category inside
 * itself". The registry is the sanctioned seam: it is `@Global()`, it answers
 * yes or no, and the taxonomy module answers *through* it by way of the hook it
 * registered. Nothing here learns what a rule says or what a hotel is.
 *
 * Filtering after the query rather than inside it is deliberate: the rules are
 * a handful of rows with an *ancestor-path* semantics that SQL would have to
 * re-implement, the registry short-circuits without touching the database when
 * no hook claims the key (the state of every fresh installation), and the
 * answers are memoised per request so a page of results costs one evaluation
 * per distinct category set.
 *
 * Postgres today; P21 moves the query to `business_index` and P44 binds a
 * result to a booking. `VenueSearchQuery` is fixed in `@jeiger/contracts` so
 * neither move changes the caller.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  VenueCapabilityWriteSchema,
  type ConfigContext,
  type VenueAvailability,
  type VenueCapabilityWrite,
  type VenuePricing,
  type VenueResult,
  type VenueSearchQuery,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ModeEligibilityRegistry } from '../../entitlement/mode/mode-eligibility.registry.js';
import { BusinessBadgeService } from '../badges/business-badge.service.js';
import { BUSINESS_AUDIT_ACTIONS, BUSINESS_ENTITY_TYPES } from '../business.constants.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessStore } from '../business.store.js';
import type { BusinessRow } from '../entities/business.entity.js';
import { BusinessService } from '../listing/business.service.js';

/** The feature key `TAX-4` gates a venue on. */
const VENUE_FEATURE = 'venue.book' as const;

export class VenueRejectedError extends Error {
  constructor(
    readonly reason: 'not_found' | 'invalid' | 'too_large',
    message: string,
  ) {
    super(message);
    this.name = 'VenueRejectedError';
  }
}

@Injectable()
export class VenueService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly businesses: BusinessService,
    private readonly modes: ModeEligibilityRegistry,
    private readonly badges: BusinessBadgeService,
    private readonly config: ConfigStore,
    private readonly events: BusinessEvents,
    private readonly audit: AuditService,
  ) {}

  /**
   * Turn the capability on or off, with its capacity, pricing and availability.
   *
   * The `@Requires('venue.book')` on the route has already settled whether this
   * *kind* of business may be a venue. What is left here is the numeric ceiling
   * — `business.venue_capacity_max`, a guard against a typo rather than a
   * statement about what a venue may be.
   */
  async setCapability(
    businessId: string,
    input: VenueCapabilityWrite,
    actorId: string | null,
  ): Promise<BusinessRow> {
    const parsed = VenueCapabilityWriteSchema.safeParse(input);
    if (!parsed.success) {
      throw new VenueRejectedError('invalid', 'A venue-capable listing states a capacity.');
    }

    const existing = await this.businesses.get(businessId);
    const context = await this.businesses.configContext(existing.locationId);
    const maxCapacity = await this.config.get('business.venue_capacity_max', context);

    const capacity = parsed.data.venueCapacity ?? null;
    if (capacity !== null && capacity > maxCapacity) {
      throw new VenueRejectedError(
        'too_large',
        `A venue may declare at most ${maxCapacity} places.`,
      );
    }

    const updated = await this.dataSource.transaction(async (manager) => {
      const saved = await this.store.update(
        businessId,
        {
          venueCapable: parsed.data.venueCapable,
          // Turning the capability off clears the three fields that only mean
          // something while it is on, rather than leaving a stale price list that
          // reappears the next time somebody ticks the box.
          venueCapacity: parsed.data.venueCapable ? capacity : null,
          venuePricing: parsed.data.venueCapable
            ? ((parsed.data.venuePricing ?? null) as VenuePricing | null)
            : null,
          venueAvailability: parsed.data.venueCapable
            ? ((parsed.data.venueAvailability ?? null) as VenueAvailability | null)
            : null,
        },
        manager,
      );

      /*
       * `BIZ-4` is the capability a venue search resolves on, so a listing that
       * stopped appearing in event forms is a question somebody will ask. The
       * activity log answers it with who ticked the box and when — inside the
       * transaction that ticked it, per CLAUDE.md.
       */
      if (saved !== undefined) {
        await this.audit.record(
          {
            actorId,
            action: BUSINESS_AUDIT_ACTIONS.venueSet,
            entityType: BUSINESS_ENTITY_TYPES.business,
            entityId: businessId,
            before: {
              venueCapable: existing.venueCapable,
              venueCapacity: existing.venueCapacity,
            },
            after: { venueCapable: saved.venueCapable, venueCapacity: saved.venueCapacity },
          },
          manager,
        );
      }
      return saved;
    });
    if (updated === undefined) throw new VenueRejectedError('not_found', 'No such business.');

    await this.events.updated({ businessId, change: 'venue', actorId });
    return updated;
  }

  /**
   * `GET /businesses/venues?q=&near=` — the search an event form runs.
   *
   * Over-fetches by a factor and then filters, because eligibility is applied
   * after the query: asking for exactly `limit` rows would return short pages
   * whenever a rule excluded one. The factor is bounded and the loop is not —
   * one page in, one page out, and a market where most venue-capable listings
   * are ineligible is one whose administrator has just changed a rule and
   * should re-check the flags.
   */
  async search(
    query: VenueSearchQuery,
    context: ConfigContext = {},
  ): Promise<{ items: VenueResult[]; hasMore: boolean }> {
    const limit = query.limit ?? 20;
    const radiusKm = query.radiusKm ?? (await this.config.get('search.default_radius_km', context));

    const candidates = await this.store.searchVenues({
      text: query.q,
      center: query.near,
      radiusM: query.near === undefined ? undefined : radiusKm * 1000,
      minCapacity: query.minCapacity,
      categoryId: query.categoryId,
      // One extra so `hasMore` is a fact rather than a guess, and a margin for
      // whatever eligibility removes.
      limit: limit * 2 + 1,
      offset: 0,
    });

    const eligible = await this.filterEligible(candidates);
    const page = eligible.slice(0, limit);

    const badges = await this.badges.badgesForMany(page, context);

    return {
      items: page.map((candidate, index) => ({
        id: candidate.id,
        slug: candidate.slug,
        name: candidate.name,
        coordinates: candidate.coordinates,
        distanceM: candidate.distanceM,
        venueCapacity: candidate.venueCapacity,
        venuePricing: (candidate.venuePricing ?? null) as VenuePricing | null,
        priceLevel: (candidate.priceLevel ?? null) as VenueResult['priceLevel'],
        categoryIds: candidate.categoryIds,
        badges: badges[index] ?? [],
      })),
      hasMore: eligible.length > limit,
    };
  }

  /**
   * Is this particular listing usable as a venue right now?
   *
   * What P44's booking flow asks before it creates a request, and what a
   * business page's "Create Event here" button is rendered from. Both halves
   * are checked: the flag *and* the category rule, because the flag can outlive
   * the rule that permitted it.
   */
  async isEligibleVenue(businessId: string): Promise<boolean> {
    const row = await this.store.findById(businessId);
    if (row === undefined || !row.venueCapable || row.status !== 'published') return false;

    const categoryIds = await this.store.categoryIdsOf(businessId);
    const decision = await this.modes.eligible(VENUE_FEATURE, { categoryIds });
    return decision.eligible;
  }

  /**
   * Drop every candidate whose categories are not venue-eligible.
   *
   * Memoised per call by category set: a page of restaurants asks the registry
   * once for "restaurant" rather than once per row, and the registry itself
   * short-circuits before touching the database when no hook claims
   * `venue.book` at all.
   */
  private async filterEligible<T extends { categoryIds: string[] }>(
    candidates: readonly T[],
  ): Promise<T[]> {
    if (candidates.length === 0) return [];

    const verdicts = new Map<string, boolean>();
    const kept: T[] = [];

    for (const candidate of candidates) {
      const key = candidate.categoryIds.join(',');
      let allowed = verdicts.get(key);
      if (allowed === undefined) {
        // Sequential and memoised: the map is what stops this being one call
        // per row, and a `Promise.all` would defeat it by starting every
        // evaluation before the first answer is cached.
        // oxlint-disable-next-line no-await-in-loop
        allowed = (await this.modes.eligible(VENUE_FEATURE, { categoryIds: candidate.categoryIds }))
          .eligible;
        verdicts.set(key, allowed);
      }
      if (allowed) kept.push(candidate);
    }

    return kept;
  }
}
