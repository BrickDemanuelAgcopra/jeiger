/**
 * `product.updated` — the one event this folder publishes.
 *
 * Already catalogued in `DOMAIN_EVENT_NAMES` as a change-data-capture event,
 * beside `business.updated` and `profile.updated`, and it works the same way.
 *
 * **One name for every write to a product**: the fields, the images, the
 * featured flag, the moderation decision, the archival. Every consumer reacts
 * identically — P21 reindexes `product_index`, P23's cached masonry
 * revalidates, P33's dashboard refreshes — and five names would be five
 * subscriptions doing one thing. `payload.change` says which part moved, so a
 * consumer that does care can filter.
 *
 * **The counters do not publish.** They move on a debounced job, potentially
 * every minute for a popular product, and an event per roll-up would be a
 * reindex per minute per product for a number that changes the ranking by a
 * fraction. P21 reads `product_stats` at refresh time instead — the same
 * arrangement `business.updated` has with "open now", which is computed at
 * refresh rather than pushed.
 *
 * **A failed publish is logged and never thrown.** The write is committed by
 * the time this runs, so the API's answer is already correct; a lost event
 * costs a stale index entry until the next reindex, not a wrong product. The
 * trade `BusinessEvents`, `ProfileEvents` and `TaxonomyEvents` all make.
 *
 * **The payload carries no product content.** Not the name, not the price, not
 * the images — a domain event is read by consumers with no business seeing it,
 * and a consumer that needs the content reads the product.
 */

import { Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../../infra/event-bus/event-bus.publisher.js';

/** Which part of the product moved. */
export type ProductChangeKind = 'details' | 'images' | 'featured' | 'status';

export interface ProductChange {
  readonly productId: string;
  readonly businessId: string;
  readonly change: ProductChangeKind;
  /** An administrator, when one caused it; otherwise the team member who did. */
  readonly actorId?: string | null;
  readonly byAdmin?: boolean;
}

@Injectable()
export class ProductEvents {
  private readonly logger = new Logger(ProductEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  async updated(change: ProductChange): Promise<void> {
    try {
      await this.events.publish({
        name: 'product.updated',
        actor:
          change.byAdmin === true && change.actorId != null
            ? { type: 'admin', id: change.actorId }
            : change.actorId == null
              ? { type: 'system' }
              : { type: 'user', id: change.actorId },
        subject: { type: 'product', id: change.productId },
        payload: {
          productId: change.productId,
          businessId: change.businessId,
          change: change.change,
        },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish product.updated for ${change.productId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
