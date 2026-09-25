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

import { Inject, Injectable, Logger } from '@nestjs/common';
import { isOfficialEventType, type AdSubject } from '@jeiger/contracts';

import { BusinessService } from '../../business/listing/business.service.js';
import { HoursService } from '../../business/hours/hours.service.js';
import { ProductService } from '../../business/products/product.service.js';
import { MEDIA_LOOKUP, type MediaLookupPort } from '../../content/media/media-lookup.port.js';
import {
  EVENT_BOOKINGS,
  type EventBookingFacts,
  type EventBookingsPort,
} from '../../event/bookings/event-bookings.port.js';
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
  ) {}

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
    }
  }
}

export function keyOf(subject: AdSubject): string {
  return `${subject.type}:${subject.id}`;
}
