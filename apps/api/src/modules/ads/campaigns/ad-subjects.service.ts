/**
 * What a campaign promotes, asked of the modules that own it (P79; ADR-087 §3).
 *
 * Three questions, each answered by the owner's exported service or port and
 * never by a table read:
 *
 * - **is it this business's?** — its own listing, one of its products
 *   (`ProductService`), or an event whose venue it is (`EVENT_BOOKINGS`).
 *   An organizer's Event Boost of an event held elsewhere is EVT-10's (P87):
 *   `ads.campaigns` is a business capability (q514);
 * - **may this image be used?** — a picture the business or the promoted
 *   product owns (`MEDIA_LOOKUP`). Whether it is *approved* is asked again at
 *   serving time (`MEDIA_CARDS`), so an image moderation later rejects stops
 *   being drawn without anybody editing the campaign;
 * - **is it live?** — a published listing, an active product on one, a
 *   published event still to come. A campaign whose subject went away stops
 *   serving; nothing is deleted.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import {
  isOfficialEventType,
  type AdSubject,
  type AdTargetingOptions,
  type BrandLocation,
} from '@jeiger/contracts';

import { BusinessService } from '../../business/listing/business.service.js';
import {
  BUSINESS_BRANDING,
  type BusinessBrandingPort,
} from '../../business/page/business-branding.port.js';
import { HoursService } from '../../business/hours/hours.service.js';
import {
  ORGANIZATION_LOCATIONS,
  type OrganizationFacts,
  type OrganizationLocationsPort,
} from '../../business/organizations/organization-locations.port.js';
import { ProductService } from '../../business/products/product.service.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import {
  EVENT_BOOKINGS,
  type EventBookingFacts,
  type EventBookingsPort,
} from '../../event/bookings/event-bookings.port.js';
import { LocationService } from '../../geo/locations/location.service.js';
import { CatalogService } from '../../taxonomy/catalogs/catalog.service.js';
import { CategoryService } from '../../taxonomy/categories/category.service.js';
import { AdsRejectedError } from '../ads.errors.js';

/** Where a business is, for pricing and pacing: its country and its clock. */
export interface AdvertiserPlace {
  readonly region: string | null;
  readonly timezone: string;
}

@Injectable()
export class AdSubjectsService {
  private readonly logger = new Logger(AdSubjectsService.name);

  constructor(
    private readonly businesses: BusinessService,
    private readonly hours: HoursService,
    private readonly products: ProductService,
    @Inject(MEDIA_LOOKUP) private readonly media: MediaLookupPort,
    @Inject(EVENT_BOOKINGS) private readonly events: EventBookingsPort,
    // P101c. Optional so a composition root (or a hand-built test) without
    // enterprise organizations simply has no brand: nothing of an organization
    // is owned or live.
    @Optional()
    @Inject(ORGANIZATION_LOCATIONS)
    private readonly organizations?: OrganizationLocationsPort,
    @Optional() private readonly locations?: LocationService,
    // TASK-101o. Optional so a root without the business page's upgrades draws no partner logo.
    @Optional()
    @Inject(BUSINESS_BRANDING)
    private readonly branding?: BusinessBrandingPort,
    // TASK-314. Optional so a hand-built service relates no listing to another.
    @Optional() private readonly categories?: CategoryService,
    // TASK-316. Optional so a hand-built service offers no interest to aim at.
    @Optional() private readonly catalogs?: CatalogService,
  ) {}

  /* ------------------------------------------------- P101c · organizations */

  /** The organization's facts, or `null` — unknown, or no organizations here. */
  async organizationOf(organizationId: string): Promise<OrganizationFacts | null> {
    if (this.organizations === undefined) return null;
    return this.organizations.organizationOf(organizationId);
  }

  /**
   * What an organization's campaign may promote: the organization itself (a
   * brand), one of its active locations, or a product of one (ADR-143 §2).
   * Anything else is the same `subject_not_owned` a business gets for somebody
   * else's shop.
   *
   * @throws AdsRejectedError `not_found` or `subject_not_owned`
   */
  async assertOrganizationOwned(organizationId: string, subject: AdSubject): Promise<void> {
    if (subject.type === 'organization') {
      if (subject.id !== organizationId) {
        throw new AdsRejectedError('subject_not_owned', 'A brand can promote only itself.');
      }
      return;
    }
    const businessId = await this.ownerOf(subject);
    if (businessId === undefined)
      throw new AdsRejectedError('not_found', 'There is no such thing to promote.');
    const organization =
      businessId === '' || this.organizations === undefined
        ? null
        : await this.organizations.activeOrganizationOf(businessId);
    if (organization !== organizationId) {
      throw new AdsRejectedError(
        'subject_not_owned',
        'An organization can promote only its active locations and their products.',
      );
    }
  }

  /**
   * An organization's creative image: a picture from the gallery of the
   * listing it promotes (or the promoted product), or — for a brand — of any
   * of its active locations.
   *
   * @throws AdsRejectedError `image_not_owned`
   */
  async assertOrganizationImage(
    organizationId: string,
    subject: AdSubject,
    mediaId: string | null,
  ): Promise<void> {
    if (mediaId === null) return;
    const listings: string[] = [];
    if (subject.type === 'organization') {
      const locations = (await this.organizations?.activeLocationsOf(organizationId)) ?? [];
      listings.push(...locations.map((location) => location.businessId));
    } else {
      const owner = await this.ownerOf(subject);
      if (owner !== undefined && owner !== '') listings.push(owner);
    }
    const galleries = await Promise.all([
      ...listings.map((businessId) => this.media.mediaIdsFor('business', businessId, 'image')),
      subject.type === 'product'
        ? this.media.mediaIdsFor('product', subject.id, 'image')
        : Promise.resolve<string[]>([]),
    ]);
    if (!galleries.some((gallery) => gallery.includes(mediaId))) {
      throw new AdsRejectedError(
        'image_not_owned',
        'A creative must use a picture from a location’s own gallery or the promoted product.',
      );
    }
  }

  /**
   * P101g · the organization's active locations now — what an audience rule
   * may name. Empty for an unknown organization or a root without the port.
   */
  async activeLocationIdsOf(organizationId: string): Promise<Set<string>> {
    if (this.organizations === undefined) return new Set();
    const locations = await this.organizations.activeLocationsOf(organizationId);
    return new Set(locations.map((location) => location.businessId));
  }

  /**
   * P101g · what a dynamic creative may say about each listing: its name, and
   * the name of the city it is in (`null` when that cannot be read). A listing
   * that cannot be read, or is not published, is absent — it fills nothing.
   */
  async creativeFactsOf(
    businessIds: readonly string[],
  ): Promise<Map<string, { readonly name: string; readonly city: string | null }>> {
    const facts = new Map<string, { readonly name: string; readonly city: string | null }>();
    await Promise.all(
      [...new Set(businessIds)].map(async (businessId) => {
        const business = await this.businesses.get(businessId).catch(() => undefined);
        if (business?.status !== 'published') return;
        const city =
          business.locationId === null || this.locations === undefined
            ? null
            : await this.locations
                .get(business.locationId)
                .then((location) => location.name)
                .catch(() => null);
        facts.set(businessId, { name: business.name, city });
      }),
    );
    return facts;
  }

  /**
   * P101g · a co-brand partner as a creative names it: a published listing's
   * name, or `null` (unknown, unpublished, or unreadable).
   */
  async partnerName(businessId: string): Promise<string | null> {
    const business = await this.businesses.get(businessId).catch(() => undefined);
    return business?.status === 'published' ? business.name : null;
  }

  /**
   * TASK-101o (q998) · the partner listing's logo media id, by its page's own
   * `branding` rule, or `null`. Never throws: a partner drawn without its logo
   * is the advertisement that was approved, minus a picture.
   */
  async partnerLogoOf(businessId: string): Promise<string | null> {
    if (this.branding === undefined) return null;
    try {
      return await this.branding.logoOf(businessId);
    } catch (error) {
      this.logger.warn(
        `no logo for co-brand partner ${businessId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return null;
    }
  }

  /** The listing a subject belongs to (`null` for a brand or an unknown one). */
  async listingOf(subject: AdSubject): Promise<string | null> {
    if (subject.type === 'organization') return null;
    const owner = await this.ownerOf(subject).catch(() => undefined);
    return owner === undefined || owner === '' ? null : owner;
  }

  /**
   * A brand's drawable locations: its active locations whose listing is
   * published, each with the places it is in (its city and that city's
   * ancestors), while the organization is active. Never throws — a location
   * that cannot be asked about is left out, the "fail toward showing less"
   * rule.
   */
  async brandLocations(organizationId: string): Promise<BrandLocation[]> {
    if (this.organizations === undefined) return [];
    try {
      const organization = await this.organizations.organizationOf(organizationId);
      if (organization?.status !== 'active') return [];
      const locations = await this.organizations.activeLocationsOf(organizationId);
      const drawn = await Promise.all(
        locations.map(async ({ businessId }): Promise<BrandLocation | null> => {
          const business = await this.businesses.get(businessId).catch(() => undefined);
          if (business?.status !== 'published') return null;
          return { businessId, placeIds: await this.lineageOf(business.locationId) };
        }),
      );
      return drawn.filter((location): location is BrandLocation => location !== null);
    } catch (error) {
      this.logger.warn(
        `could not read brand ${organizationId}; not serving it: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  /** A listing's city and that city's ancestors; just the city when they cannot be read. */
  private async lineageOf(locationId: string | null): Promise<string[]> {
    if (locationId === null) return [];
    if (this.locations === undefined) return [locationId];
    try {
      return (await this.locations.ancestors(locationId)).map((node) => node.id);
    } catch {
      return [locationId];
    }
  }

  /** @throws AdsRejectedError `not_found` or `subject_not_owned` */
  async assertOwned(businessId: string, subject: AdSubject): Promise<void> {
    const owner = await this.ownerOf(subject);
    if (owner === undefined)
      throw new AdsRejectedError('not_found', 'There is no such thing to promote.');
    if (owner !== businessId) {
      throw new AdsRejectedError(
        'subject_not_owned',
        subject.type === 'event'
          ? 'A business can promote only events held at its own venue.'
          : 'A business can promote only its own listing and products.',
      );
    }
  }

  /**
   * An organizer promoting their own event (P87a · `EVT-10`).
   *
   * The business check above asks "is this event held at your venue?"; this one
   * asks "is this your event?", which is the other half feature map §11's
   * Business/Organizer column names and the half that reaches the events with
   * no venue business at all — every Date Event, every standalone Meetup.
   *
   * It is deliberately the **organizer alone** and not "anybody who may edit
   * the event". `EventBookingFacts` carries `organizerUserId` and no group, and
   * spending somebody's money is not the same permission as editing their
   * event; a group editor buying a boost is recorded as an open question
   * rather than guessed at (PRD §12).
   *
   * @throws AdsRejectedError `not_found` or `subject_not_owned`
   */
  async assertOrganizerOwned(userId: string, eventId: string): Promise<EventBookingFacts> {
    const facts = await this.events.factsFor(eventId);
    if (facts === undefined)
      throw new AdsRejectedError('not_found', 'There is no such event to promote.');
    if (facts.organizerUserId !== userId) {
      throw new AdsRejectedError(
        'subject_not_owned',
        'You can boost only an event you are the organizer of.',
      );
    }
    /*
     * P88f · an official event's `organizerUserId` names the staff member who
     * created it and confers nothing (P88c). Letting them boost it would move
     * the platform's promotion through one employee's card — the reason an
     * official event is free and books no venue (PRD §12 q701).
     */
    if (isOfficialEventType(facts.type)) {
      throw new AdsRejectedError(
        'subject_not_owned',
        'An official event is the platform’s, so it cannot be boosted from a personal account.',
      );
    }
    return facts;
  }

  /** @throws AdsRejectedError `image_not_owned` */
  async assertImage(businessId: string, subject: AdSubject, mediaId: string | null): Promise<void> {
    if (mediaId === null) return;
    const [ownImages, subjectImages] = await Promise.all([
      this.media.mediaIdsFor('business', businessId, 'image'),
      subject.type === 'product'
        ? this.media.mediaIdsFor('product', subject.id, 'image')
        : Promise.resolve<string[]>([]),
    ]);
    if (!ownImages.includes(mediaId) && !subjectImages.includes(mediaId)) {
      throw new AdsRejectedError(
        'image_not_owned',
        'A creative must use a picture from the business’s own gallery or the promoted product.',
      );
    }
  }

  /**
   * TASK-326 · whether a listing's own page is kept clear of other businesses'
   * advertising (the Enhanced profile, asked of the listing's module). A
   * service built without that port sells every page, as before. Not caught
   * here: a failed read throws, and the server serves nothing.
   */
  async keepsCompetitorsOut(businessId: string): Promise<boolean> {
    return (await this.branding?.keepsCompetitorsOut(businessId)) ?? false;
  }

  /**
   * TASK-314 · a listing's categories with every ancestor of each — what
   * `relatedByCategory` compares on a listing's page. Never throws: a listing
   * whose categories cannot be read has none, and is related to nothing.
   */
  async categoryLineageOf(businessId: string): Promise<string[]> {
    if (this.categories === undefined) return [];
    try {
      const own = await this.businesses.categoryIdsOf(businessId);
      const paths = await Promise.all(own.map((id) => this.categories?.ancestors(id) ?? []));
      return [...new Set([...own, ...paths.flat().map((node) => node.id)])];
    } catch (error) {
      this.logger.warn(
        `could not read the categories of ${businessId}: ${error instanceof Error ? error.message : String(error)}`,
      );
      return [];
    }
  }

  /**
   * TASK-316 · what a business may aim a campaign at (`AdTargetingOptions`):
   * its own categories and their parents, narrowest first; its own place and
   * the areas above it, narrowest first; and the interest catalogue in one
   * language. A list that cannot be read is empty rather than an error — the
   * form then simply offers less.
   */
  async targetingOptions(businessId: string, locale?: string): Promise<AdTargetingOptions> {
    const business = await this.businesses.get(businessId);
    const own = new Set(await this.businesses.categoryIdsOf(businessId));
    const categories = new Map<string, AdTargetingOptions['categories'][number]>();
    for (const id of own) {
      // oxlint-disable-next-line no-await-in-loop -- a listing files under at most a handful of categories.
      const path = await (this.categories?.ancestors(id) ?? Promise.resolve([])).catch(() => []);
      for (const node of path.toReversed()) {
        if (!categories.has(node.id)) {
          categories.set(node.id, { id: node.id, name: node.name, own: own.has(node.id) });
        }
      }
    }
    const places =
      business.locationId === null || this.locations === undefined
        ? []
        : await this.locations.ancestors(business.locationId).catch(() => []);
    const interests =
      this.catalogs === undefined
        ? []
        : await this.catalogs.items('interests', locale).catch(() => []);
    return {
      categories: [...categories.values()].toSorted((a, b) => Number(b.own) - Number(a.own)),
      locations: places
        .toReversed()
        .map((node) => ({ id: node.id, name: node.name, own: node.id === business.locationId })),
      interests: interests.map((item) => ({ key: item.key, label: item.label })),
    };
  }

  /**
   * TASK-316 · these categories and every ancestor of each, so a campaign
   * aimed at a parent category matches a page about one of its children.
   * Never throws: a category that cannot be read stands alone, as before.
   */
  async withCategoryAncestors(categoryIds: readonly string[]): Promise<string[]> {
    const categories = this.categories;
    if (categories === undefined || categoryIds.length === 0) return [...categoryIds];
    const paths = await Promise.all(
      categoryIds.map((id) => categories.ancestors(id).catch(() => [])),
    );
    return [...new Set([...categoryIds, ...paths.flat().map((node) => node.id)])];
  }

  /**
   * TASK-316 · the place containing a point and everything above it, or
   * nothing. Never throws: a viewer who cannot be placed matches no place.
   */
  async placeLineageAt(point: {
    readonly latitude: number;
    readonly longitude: number;
  }): Promise<string[]> {
    if (this.locations === undefined) return [];
    try {
      const place = await this.locations.containing(point);
      if (place === undefined) return [];
      return [...new Set([place.id, ...(await this.lineageOf(place.id))])];
    } catch {
      return [];
    }
  }

  /** The business's country and zone, fixed on the campaign when it is created. */
  async placeOf(businessId: string): Promise<AdvertiserPlace> {
    const business = await this.businesses.get(businessId);
    const [context, timezone] = await Promise.all([
      this.businesses.configContext(business.locationId),
      this.hours.timezoneOf(business).catch(() => null),
    ]);
    return { region: context.region ?? null, timezone: timezone ?? 'UTC' };
  }

  /**
   * Which of these subjects may be shown right now. Never throws: a subject
   * whose owner cannot be asked is not shown (the P64 "fail toward showing
   * less" rule — an advertisement is the last thing that should outlive an
   * outage of the page it links to).
   */
  async liveSubjects(subjects: readonly AdSubject[], now: Date): Promise<Set<string>> {
    const live = new Set<string>();
    const unique = new Map(subjects.map((subject) => [keyOf(subject), subject]));
    await Promise.all(
      [...unique.values()].map(async (subject) => {
        try {
          if (await this.isLive(subject, now)) live.add(keyOf(subject));
        } catch (error) {
          this.logger.warn(
            `could not check ${keyOf(subject)}; not serving it: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }),
    );
    return live;
  }

  /* ---------------------------------------------------------------- private */

  private async ownerOf(subject: AdSubject): Promise<string | undefined> {
    switch (subject.type) {
      case 'business': {
        const business = await this.businesses.get(subject.id).catch(() => undefined);
        return business?.id;
      }
      case 'product': {
        const product = await this.products.get(subject.id).catch(() => undefined);
        return product?.businessId;
      }
      case 'event': {
        const facts = await this.events.factsFor(subject.id);
        if (facts === undefined) return undefined;
        return facts.venueBusinessId ?? '';
      }
      // P101c · a brand is no listing's. A business's campaign naming one is
      // refused as not its own; an organization's asks `assertOrganizationOwned`.
      case 'organization':
        return '';
    }
  }

  private async isLive(subject: AdSubject, now: Date): Promise<boolean> {
    switch (subject.type) {
      case 'business': {
        const business = await this.businesses.get(subject.id).catch(() => undefined);
        return business?.status === 'published';
      }
      case 'product': {
        const product = await this.products.getPublic(subject.id).catch(() => undefined);
        return product !== undefined;
      }
      case 'event': {
        const facts = await this.events.factsFor(subject.id);
        return (
          facts !== undefined &&
          facts.status === 'published' &&
          (facts.startsAt === null || facts.startsAt.getTime() > now.getTime())
        );
      }
      case 'organization':
        return (await this.brandLocations(subject.id)).length > 0;
    }
  }
}

export function keyOf(subject: AdSubject): string {
  return `${subject.type}:${subject.id}`;
}
