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
 * ## `business_index` first, PostgreSQL behind it (P44)
 *
 * The matching — text with typo tolerance, radius, capacity, category — is
 * `VENUE_INDEX`'s. The hits are ids, hydrated here from `businesses`, so the
 * price, capacity and categories a result shows are the rows' and never an
 * index copy, and a listing unpublished a moment ago is dropped by the row
 * filter even if its document has not yet been deleted. An index that cannot
 * answer falls back to the PostgreSQL query this service ran before P44,
 * logged: an event form whose venue box goes empty because OpenSearch is
 * restarting is a worse failure than a slower, less forgiving search.
 *
 * ## The availability hint (P44)
 *
 * With a `startsAt`, every result carries `evaluateVenueAvailability`'s answer
 * for that slot: the venue's declared windows, blackouts and notice, and the
 * places accepted bookings already hold (`VENUE_OCCUPANCY`, answered by
 * `modules/restaurant`). A hint and never a filter — the venue decides each
 * request, and hiding a venue because its declared Friday ends at 23:00 would
 * stop an organizer asking about 23:30.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  evaluateVenueAvailability,
  VenueCapabilityWriteSchema,
  type BusinessAddress,
  type ConfigContext,
  type VenueAvailability,
  type VenueAvailabilityHint,
  type VenueCapabilityWrite,
  type VenuePricing,
  type VenueResult,
  type VenueSearchQuery,
  venueTier,
  type VenueMode,
  type VenueTier,
  venueCalendarSchedule,
  type BusinessSchedule,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { ModeEligibilityRegistry } from '../../entitlement/mode/mode-eligibility.registry.js';
import { FlagsService } from '../../flags/flags.service.js';
import { VENUE_INDEX, type VenueIndexPort } from '../../search/query/venue-index.port.js';
import { BusinessBadgeService } from '../badges/business-badge.service.js';
import { BUSINESS_AUDIT_ACTIONS, BUSINESS_ENTITY_TYPES } from '../business.constants.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessStore, type VenueCandidate } from '../business.store.js';
import type { BusinessRow } from '../entities/business.entity.js';
import { HoursService } from '../hours/hours.service.js';
import { BusinessService } from '../listing/business.service.js';
import { VENUE_OCCUPANCY, type VenueOccupancyPort } from './venue-occupancy.port.js';
import { VenueOffersService } from './venue-offers.service.js';
import { VenueRejectedError } from './venue-rejected.error.js';

/** The feature key `TAX-4` gates a venue on. */
const VENUE_FEATURE = 'venue.book' as const;

export { VenueRejectedError } from './venue-rejected.error.js';

/**
 * What a booking needs to know about its venue (P44). The capacity is the
 * ceiling an acceptance is counted against; `bookable` is `isEligibleVenue`.
 */
export interface VenueBookingProfile {
  readonly id: string;
  readonly name: string;
  readonly bookable: boolean;
  readonly capacity: number | null;
  readonly availability: VenueAvailability | null;
  readonly timezone: string | null;
}

@Injectable()
export class VenueService {
  private readonly logger = new Logger(VenueService.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly businesses: BusinessService,
    private readonly modes: ModeEligibilityRegistry,
    private readonly badges: BusinessBadgeService,
    private readonly config: ConfigStore,
    private readonly events: BusinessEvents,
    private readonly audit: AuditService,
    private readonly hours: HoursService,
    @Inject(VENUE_INDEX) private readonly index: VenueIndexPort,
    @Optional() @Inject(VENUE_OCCUPANCY) private readonly occupancy?: VenueOccupancyPort,
    // TASK-240: absent in a root built without it, where no venue offers a type.
    @Optional() private readonly offers?: VenueOffersService,
    // TASK-241e/f: `venue_tiers`, `venue_location_only`. Absent reads as off.
    @Optional() private readonly flags?: FlagsService,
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
    now: Date = new Date(),
  ): Promise<{ items: VenueResult[]; hasMore: boolean }> {
    const limit = query.limit ?? 20;
    const radiusKm = query.radiusKm ?? (await this.config.get('search.default_radius_km', context));
    // One extra so `hasMore` is a fact rather than a guess, and a margin for
    // whatever eligibility removes.
    // TASK-240: a venue-type filter is applied after the query too, so it
    // over-fetches further rather than returning short pages.
    const fetch = query.venueTypeId === undefined ? limit * 2 + 1 : limit * 4 + 1;

    const candidates = await this.candidates(query, radiusKm, fetch);
    const eligible = await this.filterByVenueType(
      await this.filterEligible(candidates),
      query.venueTypeId,
    );
    const page = eligible.slice(0, limit);

    const [badges, availability, venueTypes, places] = await Promise.all([
      this.badges.badgesForMany(page, context),
      this.availabilityFor(page, query, now),
      this.offers?.summariesFor(page.map((candidate) => candidate.id)) ?? new Map(),
      // TASK-241e/f: the tier and whether it takes bookings.
      this.placeFactsFor(page.map((candidate) => candidate.id)),
    ]);

    return {
      items: page.map((candidate, index) => {
        const item: VenueResult = {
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
          availability: availability[index] ?? null,
          venueTypes: venueTypes.get(candidate.id) ?? [],
        };
        // TASK-241e/f: the tier and whether it takes bookings, when either flag is on.
        const place = places.get(candidate.id);
        if (place?.tier != null) item.tier = place.tier;
        if (place?.bookable === false) item.bookable = false;
        return item;
      }),
      hasMore: eligible.length > limit,
    };
  }

  /**
   * The rows to filter: the index's matches hydrated from PostgreSQL, or the
   * PostgreSQL query alone when the index cannot answer. See the header.
   */
  private async candidates(
    query: VenueSearchQuery,
    radiusKm: number,
    fetch: number,
  ): Promise<VenueCandidate[]> {
    let ids: readonly string[];
    try {
      ids = await this.index.find({
        text: query.q,
        center: query.near,
        radiusKm: query.near === undefined ? undefined : radiusKm,
        minCapacity: query.minCapacity,
        categoryId: query.categoryId,
        limit: fetch,
      });
    } catch (error) {
      this.logger.warn(
        'business_index could not answer a venue search; falling back to PostgreSQL: ' +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return this.store.searchVenues({
        text: query.q,
        center: query.near,
        radiusM: query.near === undefined ? undefined : radiusKm * 1000,
        minCapacity: query.minCapacity,
        categoryId: query.categoryId,
        limit: fetch,
        offset: 0,
      });
    }

    if (ids.length === 0) return [];
    return this.store.searchVenues({ center: query.near, ids, limit: ids.length, offset: 0 });
  }

  /**
   * One hint per row, or all null when the query named no slot.
   *
   * Without a `durationMin` the slot is the start instant alone, so the hint
   * answers "may it begin then" rather than guessing how long an event lasts.
   * An occupancy read that fails leaves `remainingCapacity` unknown — never
   * zero, which would read as "full", and never the whole capacity, which
   * would read as "empty".
   */
  private async availabilityFor(
    page: readonly VenueCandidate[],
    query: VenueSearchQuery,
    now: Date,
  ): Promise<(VenueAvailabilityHint | null)[]> {
    if (query.startsAt === undefined || page.length === 0) return page.map(() => null);

    const slotStart = new Date(query.startsAt);
    const slotEnd = new Date(slotStart.getTime() + Math.max(1, query.durationMin ?? 0) * 60_000);

    let blocked: ReadonlyMap<string, number> | null = null;
    if (this.occupancy !== undefined) {
      try {
        blocked = await this.occupancy.blockedPlaces(
          page.map((candidate) => candidate.id),
          slotStart,
          slotEnd,
        );
      } catch (error) {
        this.logger.warn(
          'could not read venue occupancy for the availability hint: ' +
            (error instanceof Error ? error.message : 'unknown error'),
        );
      }
    }

    return Promise.all(
      page.map(async (candidate) =>
        evaluateVenueAvailability({
          availability: (candidate.venueAvailability ?? null) as VenueAvailability | null,
          timezone: await this.hours.timezoneOf(candidate),
          capacity: candidate.venueCapacity,
          blockedPlaces: blocked === null ? null : (blocked.get(candidate.id) ?? 0),
          slotStart,
          slotEnd,
          partySize: query.partySize ?? null,
          now,
        }),
      ),
    );
  }

  /**
   * TASK-282 (`EVT-26`; PRD §12 q1496): the listing's own country (ISO alpha-2,
   * upper case) — the rail a venue is paid on follows the venue, never the
   * organizer's IP. `null` when the listing states none.
   */
  async countryOf(businessId: string): Promise<string | null> {
    const business = await this.store.findById(businessId);
    const country = business?.address?.country;
    return typeof country === 'string' && /^[A-Za-z]{2}$/u.test(country)
      ? country.toUpperCase()
      : null;
  }

  /**
   * TASK-280 (`EVT-25`; PRD §12 q1493): what a venue's availability calendar
   * reads of the listing — its zone, the schedule its courts are offered in (its
   * own `BIZ-4` availability with blackout dates closed, else its opening
   * hours), its notice and booking window. `undefined` for an unknown listing
   * or one with no zone (a calendar cannot be drawn without one).
   */
  async calendarTerms(businessId: string): Promise<
    | {
        readonly timezone: string;
        readonly schedule: BusinessSchedule;
        readonly hoursStated: boolean;
        readonly minNoticeHours: number | null;
        readonly maxAdvanceDays: number | null;
      }
    | undefined
  > {
    const business = await this.store.findById(businessId);
    if (business === undefined) return undefined;
    const resolved = await this.hours.scheduleOf(business);
    if (resolved.timezone === null) return undefined;
    const availability = business.venueAvailability ?? null;
    const schedule = venueCalendarSchedule(availability, resolved.schedule);
    return {
      timezone: resolved.timezone,
      schedule,
      hoursStated: Object.values(schedule.weekly).some(
        (intervals) => Array.isArray(intervals) && intervals.length > 0,
      ),
      minNoticeHours: availability?.minNoticeHours ?? null,
      maxAdvanceDays: availability?.maxAdvanceDays ?? null,
    };
  }

  /**
   * The listing's categories, for PDD §6 step 3 when somebody books it (P44).
   * Server-side, never a request field — `entitlement-context.ts`' first rule.
   */
  async categoryIdsOf(businessId: string): Promise<string[]> {
    return this.store.categoryIdsOf(businessId);
  }

  /**
   * A venue as a booking sees it, or `undefined` for an id that names no
   * listing. P44's accept counts against `capacity`; the request, the thread
   * title and the organizer's notification use `name`.
   */
  async bookingProfile(businessId: string): Promise<VenueBookingProfile | undefined> {
    const row = await this.store.findById(businessId);
    if (row === undefined) return undefined;
    return {
      id: row.id,
      name: row.name,
      bookable: await this.isEligibleVenue(businessId),
      capacity: row.venueCapacity,
      availability: (row.venueAvailability ?? null) as VenueAvailability | null,
      timezone: await this.hours.timezoneOf(row),
    };
  }

  /**
   * The venue's published price list, or `null` when it has none (P45 · `CS-3`).
   *
   * What cost-share's estimate is computed from — the listing's own figures,
   * never a price a client sends (ADR-009 q4: venue and product prices are
   * authoritative). Only a bookable venue has a price the platform will quote.
   */
  /**
   * The names of several venues at once — §40's platform-wide bookings console
   * (P55).
   *
   * The same shape and the same reason as P54's `EVENT_BOOKINGS.titlesFor`: one
   * batch per page, a map so a missing row is visible rather than a silent
   * shift, and a name that cannot be resolved left absent — a bookings list
   * that dropped a row because its venue was erased would hide a commitment
   * somebody made.
   *
   * Narrower than {@link bookingProfile} deliberately: a list needs a label,
   * and resolving capacity, availability and a timezone per row would be four
   * queries apiece for figures no column shows.
   */
  async namesOf(businessIds: readonly string[]): Promise<Map<string, string>> {
    if (businessIds.length === 0) return new Map();
    const rows = await this.store.findManyWithPins(businessIds);
    return new Map([...rows].map(([id, found]) => [id, found.row.name]));
  }

  /**
   * A venue's name and street address, or `undefined` for an id that names no
   * listing — P69's Share Date, where a friend keeping watch needs to know
   * *where*. The listing's own public address (`address_json`), nothing a
   * person typed about themselves.
   */
  async placeOf(
    businessId: string,
  ): Promise<{ name: string; address: BusinessAddress | null } | undefined> {
    const row = await this.store.findById(businessId);
    if (row === undefined) return undefined;
    return { name: row.name, address: row.address };
  }

  async pricingOf(businessId: string): Promise<VenuePricing | null> {
    const row = await this.store.findById(businessId);
    if (row?.venuePricing == null) return null;
    if (!(await this.isEligibleVenue(businessId))) return null;
    return row.venuePricing;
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
    if (!decision.eligible) return false;
    // TASK-241e/f: a place (location only, or unclaimed while tiers are on) is
    // where an event is held, never a venue asked for a booking.
    const place = (await this.placeFactsFor([businessId])).get(businessId);
    return place?.bookable ?? true;
  }

  /*
   * ------------------------------------------ tiers and places (TASK-241e/f)
   */

  /**
   * Each listing's tier and whether it takes bookings, in one read. The tier is
   * `venueTier` over the claim and verification columns; `bookable` is false
   * for a location-only place (`venue_location_only` on) or an unclaimed
   * listing (`venue_tiers` on). With both flags off every listing is bookable
   * and no tier is reported.
   */
  async placeFactsFor(
    businessIds: readonly string[],
  ): Promise<Map<string, { readonly tier: VenueTier | null; readonly bookable: boolean }>> {
    const out = new Map<string, { tier: VenueTier | null; bookable: boolean }>();
    if (businessIds.length === 0) return out;
    const [tiersOn, placesOn] = await Promise.all([
      this.flagOn('venue_tiers'),
      this.flagOn('venue_location_only'),
    ]);
    if (!tiersOn && !placesOn) {
      for (const id of businessIds) out.set(id, { tier: null, bookable: true });
      return out;
    }
    const rows = await this.dataSource.query<
      {
        id: string;
        owner_user_id: string | null;
        verified_at: Date | null;
        license_verified_at: Date | null;
        mode: VenueMode | null;
      }[]
    >(
      `SELECT b.id, b.owner_user_id, b.verified_at, b.license_verified_at, m.mode
         FROM businesses b
         LEFT JOIN business_venue_modes m ON m.business_id = b.id
        WHERE b.id = ANY($1::uuid[])`,
      [[...businessIds]],
    );
    for (const row of rows) {
      const tier = venueTier({
        ownerUserId: row.owner_user_id,
        verifiedAt: row.verified_at,
        licenseVerifiedAt: row.license_verified_at,
      });
      const locationOnly = placesOn && row.mode === 'location_only';
      const unclaimed = tiersOn && tier === 'listed';
      out.set(row.id, { tier: tiersOn ? tier : null, bookable: !locationOnly && !unclaimed });
    }
    return out;
  }

  /** The listing's own mark, `bookable` when it set none. */
  async modeOf(businessId: string): Promise<VenueMode> {
    const rows = await this.dataSource.query<{ mode: VenueMode }[]>(
      `SELECT mode FROM business_venue_modes WHERE business_id = $1`,
      [businessId],
    );
    return rows[0]?.mode ?? 'bookable';
  }

  /**
   * Mark the listing bookable or location only — its owner from the dashboard,
   * an administrator from the console; audited either way.
   */
  async setMode(businessId: string, mode: VenueMode, actorId: string | null): Promise<VenueMode> {
    if (!(await this.flagOn('venue_location_only'))) {
      throw new VenueRejectedError('invalid', 'Location-only listings are not available yet.');
    }
    const business = await this.store.findById(businessId);
    if (business === undefined) throw new VenueRejectedError('not_found', 'No such business.');
    await this.dataSource.transaction(async (manager) => {
      const before = await manager.query<{ mode: VenueMode }[]>(
        `SELECT mode FROM business_venue_modes WHERE business_id = $1 FOR UPDATE`,
        [businessId],
      );
      await manager.query(
        `INSERT INTO business_venue_modes (business_id, mode, updated_by, updated_at)
         VALUES ($1, $2, $3, now())
         ON CONFLICT (business_id) DO UPDATE
           SET mode = EXCLUDED.mode, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [businessId, mode, actorId],
      );
      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.venueModeSet,
          entityType: BUSINESS_ENTITY_TYPES.business,
          entityId: businessId,
          before: { mode: before[0]?.mode ?? 'bookable' },
          after: { mode },
        },
        manager,
      );
    });
    await this.events.updated({ businessId, change: 'venue', actorId });
    return mode;
  }

  private async flagOn(key: 'venue_tiers' | 'venue_location_only'): Promise<boolean> {
    try {
      return (await this.flags?.isOn(key)) ?? false;
    } catch {
      return false;
    }
  }

  /** TASK-240: keep the venues offering `venueTypeId`; no filter keeps all. */
  private async filterByVenueType<T extends { id: string }>(
    candidates: readonly T[],
    venueTypeId: string | undefined,
  ): Promise<T[]> {
    if (venueTypeId === undefined) return [...candidates];
    if (this.offers === undefined || candidates.length === 0) return [];
    const offering = await this.offers.offering(
      candidates.map((candidate) => candidate.id),
      venueTypeId,
    );
    return candidates.filter((candidate) => offering.has(candidate.id));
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
