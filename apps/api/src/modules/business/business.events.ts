/**
 * `business.updated` and `business.claimed` — the two events the P19 prompt
 * names.
 *
 * **`business.updated` is one name for every write to the aggregate**: the
 * listing, its categories, its attributes, its hours, its venue block, its
 * status. Every consumer reacts the same way — P21 reindexes `business_index`,
 * P29's cached business page revalidates, P33's dashboard refreshes — and six
 * names would be six subscriptions doing one thing. `payload.change` says which
 * part moved, so a consumer that does care can filter. The same reasoning
 * `taxonomy.updated`, `media.updated` and `profile.updated` record.
 *
 * **`business.claimed` is separate because its consumers are not the CDC ones.**
 * A claim starts an onboarding notification, opens the dashboard to a new
 * account and, from P26, begins a billing relationship. None of those should
 * wake for an edit to opening hours, and the indexer does not care who owns a
 * listing. `business.updated` is published beside it, so the index still sees
 * the change.
 *
 * **A failed publish is logged and never thrown.** The write is committed by
 * the time this runs, so the API's answer is already correct; a lost event
 * costs a stale index entry until the next reindex, not a wrong listing. The
 * trade `ProfileEvents`, `TaxonomyEvents` and `PlanService` all make, in the
 * same words.
 *
 * **The payload carries no listing content.** Not the description, not the
 * address, not the owner's email — a domain event is read by consumers with no
 * business seeing it, and a consumer that needs the content reads the listing.
 */

import { Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

/** Which part of the aggregate moved. */
export type BusinessChangeKind =
  | 'listing'
  | 'categories'
  | 'attributes'
  | 'hours'
  | 'venue'
  | 'status'
  | 'verification'
  | 'highlights'
  /** P82 · `PAGE-1`: the logo, the custom call to action or the photo slideshow. */
  | 'branding';

export interface BusinessChange {
  readonly businessId: string;
  readonly change: BusinessChangeKind;
  /** An administrator, when one caused it; otherwise the owning account. */
  readonly actorId?: string | null;
  readonly byAdmin?: boolean;
}

@Injectable()
export class BusinessEvents {
  private readonly logger = new Logger(BusinessEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  async updated(change: BusinessChange): Promise<void> {
    await this.publish('business.updated', change, {
      businessId: change.businessId,
      change: change.change,
    });
  }

  /**
   * A listing acquired an owner.
   *
   * `business.updated` is published beside it rather than instead of it,
   * because the index carries `claimed` as a badge and a consumer subscribed
   * only to CDC would otherwise miss it.
   */
  async claimed(businessId: string, ownerUserId: string, actorId: string | null): Promise<void> {
    await this.publish(
      'business.claimed',
      { businessId, change: 'listing', actorId, byAdmin: true },
      { businessId, ownerUserId },
    );
    await this.updated({ businessId, change: 'listing', actorId, byAdmin: true });
  }

  private async publish(
    name: 'business.updated' | 'business.claimed',
    change: BusinessChange,
    payload: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.events.publish({
        name,
        actor:
          change.byAdmin === true && change.actorId != null
            ? { type: 'admin', id: change.actorId }
            : change.actorId == null
              ? { type: 'system' }
              : { type: 'user', id: change.actorId },
        subject: { type: 'business', id: change.businessId },
        payload,
      });
    } catch (error) {
      this.logger.error(
        `failed to publish ${name} for ${change.businessId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
