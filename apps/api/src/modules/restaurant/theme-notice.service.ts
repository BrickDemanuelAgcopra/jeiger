/**
 * Theme-product notices — feature map §11 ("Business sees product used as
 * theme") and §24 ("theme-product requests land in same inbox"); `INB-1`.
 *
 * When an event reaches the point at which its venue is asked (the same
 * `venue.request_on_send` rule), every business whose products are its theme
 * — other than the venue, which already sees them as the pre-order in its Venue
 * request — gets one thread in its inbox naming the event and the products,
 * and one `business.theme_product_used` notification.
 *
 * It is a notice, not a request: there is nothing to accept. Nothing in the
 * documents says a product's business may refuse to be a theme, and inventing a
 * refusal would give a shop a veto over somebody's party (PRD §12 q230).
 *
 * Once per event per business, by `venue_theme_notices`' unique key, so a
 * redelivered trigger and a later edit stay quiet.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { BUSINESS_THREAD_SUBJECT_TYPES, dashboardPath } from '@jeiger/contracts';

import { ProductService } from '../business/products/product.service.js';
import { VenueService } from '../business/venue/venue.service.js';
import type { EventBookingFacts } from '../event/bookings/event-bookings.port.js';
import { NotificationsService } from '../notification/notifications.service.js';
import {
  BUSINESS_THREADS,
  type BusinessThreadsPort,
} from '../social/inbox/business-threads.port.js';
import { VenueBookingStore } from './venue-booking.store.js';

@Injectable()
export class ThemeNoticeService {
  private readonly logger = new Logger(ThemeNoticeService.name);

  constructor(
    private readonly store: VenueBookingStore,
    private readonly products: ProductService,
    private readonly venues: VenueService,
    private readonly notifications: NotificationsService,
    @Inject(BUSINESS_THREADS) private readonly threads: BusinessThreadsPort,
  ) {}

  /** Answers how many businesses were told this time. */
  async notify(facts: EventBookingFacts): Promise<number> {
    if (facts.organizerUserId === null || facts.themeProductIds.length === 0) return 0;
    if (facts.status === 'cancelled' || facts.status === 'archived') return 0;

    const byBusiness = await this.productsByBusiness(facts);
    let told = 0;
    for (const [businessId, products] of byBusiness) {
      // Sequential: a handful of businesses, and each opens a thread.
      // oxlint-disable-next-line no-await-in-loop
      if (await this.notifyOne(facts, facts.organizerUserId, businessId, products)) told += 1;
    }
    return told;
  }

  private async productsByBusiness(
    facts: EventBookingFacts,
  ): Promise<Map<string, { id: string; name: string }[]>> {
    const byBusiness = new Map<string, { id: string; name: string }[]>();
    for (const productId of facts.themeProductIds) {
      try {
        // oxlint-disable-next-line no-await-in-loop
        const product = await this.products.getPublic(productId);
        if (product.businessId === facts.venueBusinessId) continue;
        const list = byBusiness.get(product.businessId) ?? [];
        list.push({ id: product.id, name: product.name });
        byBusiness.set(product.businessId, list);
      } catch {
        this.logger.debug?.(`theme product ${productId} is not public; no notice`);
      }
    }
    return byBusiness;
  }

  private async notifyOne(
    facts: EventBookingFacts,
    organizerUserId: string,
    businessId: string,
    products: readonly { id: string; name: string }[],
  ): Promise<boolean> {
    try {
      const noticeId = await this.store.insertNotice({
        eventId: facts.eventId,
        businessId,
        productIds: products.map((product) => product.id),
      });
      if (noticeId === null) return false;

      const title = facts.title ?? 'Untitled event';
      const productNames = products.map((product) => product.name).join(', ');
      const thread = await this.threads.openSystemThread({
        businessId,
        customerId: organizerUserId,
        subjectType: BUSINESS_THREAD_SUBJECT_TYPES.themeNotice,
        subjectId: noticeId,
        title: `Theme products · ${title}`,
        body: `“${title}” uses your products as its theme: ${productNames}.`,
      });
      await this.store.setNoticeConversation(noticeId, thread.conversationId);

      const team = await this.threads.businessTeam(businessId);
      if (team.length > 0) {
        const business = await this.venues.bookingProfile(businessId);
        await this.notifications.trigger({
          templateKey: 'business.theme_product_used',
          recipients: team.map((userId) => ({ userId })),
          variables: {
            businessName: business?.name ?? 'your business',
            eventTitle: title,
            productNames,
            inboxUrl: dashboardPath(businessId, 'inbox', thread.conversationId),
            businessId,
            conversationId: thread.conversationId,
          },
          idempotencyKey: `theme-notice:${noticeId}`,
        });
      }
      return true;
    } catch (error) {
      this.logger.error(
        `could not tell business ${businessId} about event ${facts.eventId}'s theme: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
      return false;
    }
  }
}
