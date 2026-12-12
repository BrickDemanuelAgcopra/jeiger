/**
 * What a venue offers — TASK-240 (`BIZ-8`, PRD §12 q1347, ADR-179).
 *
 * A venue-capable listing (`BIZ-4`) says which venue types it is — volleyball
 * court, function room, hotel — how many units of each, and its answers to
 * each type's facility fields. Which types it may choose is the registry's
 * answer for its categories (`VenueTypeService.openTo`), so a hotel is offered
 * "Hotel" and "Function room" and a dentist is offered nothing an administrator
 * did not open to every venue.
 *
 * The set is replaced whole, under the business's advisory lock, with one audit
 * row. The `venue_types` flag gates the write only: offers already saved are
 * still read, by the dashboard and by the venue search.
 */

import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import {
  venueCourtRulesOf,
  compactVenueDetails,
  venueBookingModelOf,
  venueDetailsProblems,
  venueTier,
  venueTierAtLeast,
  type VenueTier,
  VenueOffersWriteSchema,
  type FieldError,
  type VenueCancellationPolicy,
  type VenueOffer,
  type VenueOffersView,
  type VenueOffersWrite,
  type VenueTypeSummary,
} from '@jeiger/contracts';

import { AuditService } from '../../config/audit.service.js';
import { ConfigStore } from '../../config/config-store.service.js';
import { FlagsService } from '../../flags/flags.service.js';
import { VenueTypeService } from '../../taxonomy/venue-types/venue-type.service.js';
import { BUSINESS_AUDIT_ACTIONS, BUSINESS_ENTITY_TYPES } from '../business.constants.js';
import { BusinessEvents } from '../business.events.js';
import { BusinessStore } from '../business.store.js';
import { BusinessVenueTypeRow } from './business-venue-type.entity.js';
import { VenueRejectedError } from './venue-rejected.error.js';
import { venueOffersLockKey, VenueUnitsService } from './venue-units.service.js';

/** TASK-241c: the notice an offer asks for when it names none (Peerspace's 24 hours). */
const DEFAULT_MIN_NOTICE_HOURS = 24;

/** A write whose items do not fit the types: one field error per problem. */
export class VenueOfferProblemsError extends Error {
  constructor(readonly fieldErrors: FieldError[]) {
    super('The venue types are not valid.');
    this.name = 'VenueOfferProblemsError';
  }
}

@Injectable()
export class VenueOffersService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly store: BusinessStore,
    private readonly types: VenueTypeService,
    private readonly flags: FlagsService,
    private readonly audit: AuditService,
    private readonly events: BusinessEvents,
    private readonly units: VenueUnitsService,
    private readonly config: ConfigStore,
  ) {}

  /** The dashboard's read: what is offered, and every type this listing may add. */
  async view(businessId: string): Promise<VenueOffersView> {
    const [items, available] = await Promise.all([
      this.offersOf(businessId),
      this.types.openTo(await this.store.categoryIdsOf(businessId)),
    ]);
    return { items, available };
  }

  async offersOf(businessId: string): Promise<VenueOffer[]> {
    const rows = await this.dataSource
      .getRepository(BusinessVenueTypeRow)
      .find({ where: { businessId } });
    return rows.map((row) => ({
      venueTypeId: row.venueTypeId,
      units: row.units,
      details: row.details,
      instantBook: row.instantBook,
      minNoticeHours: row.minNoticeHours,
      unitPriceMinor: row.unitPriceMinor,
      cancelCutoffHours: row.cancelCutoffHours,
      cancellationPolicy: row.cancellationPolicy,
      turnaroundMinutes: row.turnaroundMinutes,
      maxPerUnit: row.maxPerUnit,
      adjacency: row.adjacency,
      externalBookingUrl: row.externalBookingUrl,
      integrationUnavailable: row.integrationUnavailable,
    }));
  }

  /**
   * TASK-243g (`BIZ-10`): the venue's own booking page for this type, while
   * `venue_external_booking` is on; `null` when the offer is booked through
   * JEIGER, is not offered, or the flag is off. The hold and the request both
   * ask it, so an external offer takes neither.
   */
  async externalBookingUrl(businessId: string, venueTypeId: string): Promise<string | null> {
    const row = await this.dataSource
      .getRepository(BusinessVenueTypeRow)
      .findOne({ where: { businessId, venueTypeId } });
    if (row?.externalBookingUrl == null) return null;
    return (await this.flags.isOn('venue_external_booking')) ? row.externalBookingUrl : null;
  }

  /**
   * TASK-286 (`BIZ-11`; PRD §12 q1498 (8)): the offer's court rules
   * (`court_rules`, TASK-279), one per non-empty line, at most
   * `VENUE_COURT_RULES_MAX` — what an organizer agrees to before holding.
   * Empty when the type is not offered or states none.
   */
  async courtRules(businessId: string, venueTypeId: string): Promise<string[]> {
    const row = await this.dataSource
      .getRepository(BusinessVenueTypeRow)
      .findOne({ where: { businessId, venueTypeId } });
    const text = (row?.details as Record<string, unknown> | undefined)?.['court_rules'];
    return venueCourtRulesOf(text);
  }

  /**
   * TASK-241d: what a court costs at this venue for this type, in the venue's
   * pricing currency. `undefined` when the type is not offered, has no price, or
   * the venue states no currency.
   */
  async courtPrice(
    businessId: string,
    venueTypeId: string,
  ): Promise<
    | {
        readonly unitPriceMinor: number;
        readonly currency: string;
        readonly cancelCutoffHours: number | null;
        readonly cancellationPolicy?: VenueCancellationPolicy;
      }
    | undefined
  > {
    const [row, business] = await Promise.all([
      this.dataSource
        .getRepository(BusinessVenueTypeRow)
        .findOne({ where: { businessId, venueTypeId } }),
      this.store.findById(businessId),
    ]);
    const currency = (business?.venuePricing as { currency?: unknown } | null | undefined)
      ?.currency;
    if (row?.unitPriceMinor == null || typeof currency !== 'string') return undefined;
    return {
      unitPriceMinor: row.unitPriceMinor,
      currency,
      cancelCutoffHours: row.cancelCutoffHours,
      cancellationPolicy: row.cancellationPolicy,
    };
  }

  /** TASK-243e: the venue's pricing currency, which a quote is written in; `null` when unstated. */
  async pricingCurrency(businessId: string): Promise<string | null> {
    const business = await this.store.findById(businessId);
    const currency = (business?.venuePricing as { currency?: unknown } | null | undefined)
      ?.currency;
    return typeof currency === 'string' && currency.length === 3 ? currency : null;
  }

  /**
   * TASK-241c: one offer as instant booking reads it, with the listing's tier
   * (`venueTier`, derived from the claim and verification columns). `undefined`
   * when the listing does not offer the type.
   */
  async instantOffer(
    businessId: string,
    venueTypeId: string,
  ): Promise<
    | { readonly instantBook: boolean; readonly minNoticeHours: number; readonly tier: VenueTier }
    | undefined
  > {
    const [row, business] = await Promise.all([
      this.dataSource
        .getRepository(BusinessVenueTypeRow)
        .findOne({ where: { businessId, venueTypeId } }),
      this.store.findById(businessId),
    ]);
    if (row === null || business === undefined) return undefined;
    // TASK-241f: a location-only place takes no booking, instant or otherwise.
    const mode = await this.dataSource.query<{ mode: string }[]>(
      `SELECT mode FROM business_venue_modes WHERE business_id = $1`,
      [businessId],
    );
    const place =
      mode[0]?.mode === 'location_only' && (await this.flags.isOn('venue_location_only'));
    // TASK-243g: a booking system marked down withdraws instant booking until cleared.
    const integrationUnavailable =
      row.integrationUnavailable && (await this.flags.isOn('venue_external_booking'));
    return {
      instantBook: row.instantBook && !place && !integrationUnavailable,
      minNoticeHours: row.minNoticeHours,
      tier: venueTier(business),
    };
  }

  /**
   * Each listing's offers as search results show them, active types only, in
   * the registry's order. One query for the page.
   */
  async summariesFor(businessIds: readonly string[]): Promise<Map<string, VenueTypeSummary[]>> {
    const out = new Map<string, VenueTypeSummary[]>();
    if (businessIds.length === 0) return out;
    const rows = await this.dataSource
      .getRepository(BusinessVenueTypeRow)
      .createQueryBuilder('o')
      .where('o.business_id = ANY(:ids)', { ids: [...businessIds] })
      .getMany();
    const types = await this.types.getMany(rows.map((row) => row.venueTypeId));
    for (const row of rows) {
      const type = types.get(row.venueTypeId);
      if (type?.status !== 'active') continue;
      const list = out.get(row.businessId) ?? [];
      list.push({
        id: type.id,
        key: type.key,
        kind: type.kind,
        name: type.name,
        unitNoun: type.unitNoun,
        units: row.units,
      });
      out.set(row.businessId, list);
    }
    for (const list of out.values()) {
      list.sort((a, b) => (types.get(a.id)?.position ?? 0) - (types.get(b.id)?.position ?? 0));
    }
    return out;
  }

  /** The listings among `businessIds` that offer `venueTypeId`. */
  async offering(businessIds: readonly string[], venueTypeId: string): Promise<Set<string>> {
    if (businessIds.length === 0) return new Set();
    const rows = await this.dataSource
      .getRepository(BusinessVenueTypeRow)
      .createQueryBuilder('o')
      .select('o.business_id', 'businessId')
      .where('o.business_id = ANY(:ids)', { ids: [...businessIds] })
      .andWhere('o.venue_type_id = :venueTypeId', { venueTypeId })
      .getRawMany<{ businessId: string }>();
    return new Set(rows.map((row) => row.businessId));
  }

  /** Replace the listing's offers. */
  async replace(
    businessId: string,
    input: VenueOffersWrite,
    actorId: string | null,
  ): Promise<VenueOffersView> {
    if (!(await this.flags.isOn('venue_types'))) {
      throw new VenueRejectedError('invalid', 'Venue types are not available yet.');
    }
    const parsed = VenueOffersWriteSchema.safeParse(input);
    if (!parsed.success)
      throw new VenueRejectedError('invalid', 'The venue types are not well formed.');

    const business = await this.store.findById(businessId);
    if (business === undefined) throw new VenueRejectedError('not_found', 'No such business.');
    if (!business.venueCapable && parsed.data.items.length > 0) {
      throw new VenueRejectedError('invalid', 'Make the listing available as a venue first.');
    }

    const open = new Map(
      (await this.types.openTo(await this.store.categoryIdsOf(businessId))).map((type) => [
        type.id,
        type,
      ]),
    );
    const problems: FieldError[] = [];
    const items = parsed.data.items.map((item, index) => {
      const type = open.get(item.venueTypeId);
      if (type === undefined) {
        problems.push({
          path: `items.${index}.venueTypeId`,
          code: 'not_offered',
          message: 'This listing cannot offer that venue type.',
        });
        return item;
      }
      for (const problem of venueDetailsProblems(type.facilityFields, item.details)) {
        problems.push({
          path: `items.${index}.${problem.path}`,
          code: problem.code,
          message: problem.message,
        });
      }
      return {
        venueTypeId: item.venueTypeId,
        units: item.units,
        details: compactVenueDetails(item.details),
        instantBook: item.instantBook ?? false,
        minNoticeHours: item.minNoticeHours ?? DEFAULT_MIN_NOTICE_HOURS,
        unitPriceMinor: item.unitPriceMinor ?? null,
        cancelCutoffHours: item.cancelCutoffHours ?? null,
        cancellationPolicy: item.cancellationPolicy ?? ('cutoff' as const),
        turnaroundMinutes: item.turnaroundMinutes ?? 0,
        maxPerUnit: item.maxPerUnit ?? null,
        adjacency: item.adjacency ?? ('none' as const),
        externalBookingUrl: item.externalBookingUrl ?? null,
        integrationUnavailable: item.integrationUnavailable ?? false,
      };
    });
    // TASK-243g (`BIZ-10`): an external link or an outage mark only behind its flag,
    // and an offer booked on the venue's own site takes no instant booking here.
    if (items.some((item) => item.externalBookingUrl !== null || item.integrationUnavailable)) {
      const externalOn = await this.flags.isOn('venue_external_booking');
      items.forEach((item, index) => {
        if (!externalOn) {
          if (item.externalBookingUrl !== null) {
            problems.push({
              path: `items.${index}.externalBookingUrl`,
              code: 'not_available',
              message: 'Booking on the venue’s own site is not available yet.',
            });
          }
          if (item.integrationUnavailable) {
            problems.push({
              path: `items.${index}.integrationUnavailable`,
              code: 'not_available',
              message: 'Marking the booking system unavailable is not available yet.',
            });
          }
        } else if (item.externalBookingUrl !== null && item.instantBook) {
          problems.push({
            path: `items.${index}.instantBook`,
            code: 'external',
            message: 'An offer booked on the venue’s own site takes no instant booking here.',
          });
        }
      });
    }
    // TASK-243a (ADR-181 §3): a `places` type (a golf course) is sold by player
    // place at a tee time, never held whole — instant booking only once tee
    // sheets are open (TASK-243c), which hold places rather than the course.
    const teeSheets = await this.flags.isOn('venue_tee_sheets');
    items.forEach((item, index) => {
      const type = open.get(item.venueTypeId);
      if (
        item.instantBook &&
        !teeSheets &&
        type !== undefined &&
        venueBookingModelOf(type) === 'places'
      ) {
        problems.push({
          path: `items.${index}.instantBook`,
          code: 'not_available',
          message: `${type.name} is booked by request until tee sheets are available.`,
        });
      }
    });
    // TASK-241d: a court price is in the venue's pricing currency, so there must be one.
    const currency = (business.venuePricing as { currency?: unknown } | null)?.currency;
    items.forEach((item, index) => {
      if (item.unitPriceMinor !== null && typeof currency !== 'string') {
        problems.push({
          path: `items.${index}.unitPriceMinor`,
          code: 'no_currency',
          message: 'Set the venue’s pricing currency before pricing a court.',
        });
      }
    });
    // TASK-241c (ADR-180 §4): instant booking is open only behind its flag and
    // to a venue at the configured tier — a listing nobody verified must not take
    // bookings nobody decided.
    if (items.some((item) => item.instantBook)) {
      const floor = await this.config.get('venue.instant_book_min_tier');
      const instantOn = await this.flags.isOn('venue_instant_book');
      items.forEach((item, index) => {
        if (!item.instantBook) return;
        if (!instantOn) {
          problems.push({
            path: `items.${index}.instantBook`,
            code: 'not_available',
            message: 'Instant booking is not available yet.',
          });
        } else if (!venueTierAtLeast(venueTier(business), floor)) {
          problems.push({
            path: `items.${index}.instantBook`,
            code: 'tier',
            message: `Instant booking needs a ${floor} listing. Verify this business first.`,
          });
        }
      });
    }
    if (problems.length > 0) throw new VenueOfferProblemsError(problems);

    const withUnits = await this.flags.isOn('venue_units');
    await this.dataSource.transaction(async (manager) => {
      await manager.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
        venueOffersLockKey(businessId),
      ]);
      const repository = manager.getRepository(BusinessVenueTypeRow);
      const before = await repository.find({ where: { businessId } });
      await repository.delete({ businessId });
      if (items.length > 0) {
        await repository.insert(
          items.map((item) => ({
            businessId,
            venueTypeId: item.venueTypeId,
            units: item.units,
            details: item.details,
            instantBook: item.instantBook,
            minNoticeHours: item.minNoticeHours,
            unitPriceMinor: item.unitPriceMinor,
            cancelCutoffHours: item.cancelCutoffHours,
            cancellationPolicy: item.cancellationPolicy,
            turnaroundMinutes: item.turnaroundMinutes,
            maxPerUnit: item.maxPerUnit,
            adjacency: item.adjacency,
            externalBookingUrl: item.externalBookingUrl,
            integrationUnavailable: item.integrationUnavailable,
          })),
        );
      }
      // TASK-241a: the courts follow the counts, in the same transaction.
      if (withUnits) await this.units.syncWithOffers(businessId, items, manager);
      await this.audit.record(
        {
          actorId,
          action: BUSINESS_AUDIT_ACTIONS.venueTypesSet,
          entityType: BUSINESS_ENTITY_TYPES.business,
          entityId: businessId,
          before: { venueTypes: before.map((row) => ({ id: row.venueTypeId, units: row.units })) },
          after: { venueTypes: items.map((item) => ({ id: item.venueTypeId, units: item.units })) },
        },
        manager,
      );
    });

    await this.events.updated({ businessId, change: 'venue', actorId });
    return this.view(businessId);
  }
}
