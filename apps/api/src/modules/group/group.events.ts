/**
 * `group.updated` — the one event this module publishes (PDD §11, feature map
 * §10).
 *
 * The name has been in `DOMAIN_EVENT_NAMES` since P21 and `SearchCdcConsumer`
 * has been subscribed to it since then with nothing producing it. P42 is the
 * producer. The catalogue's own note explains why the subscription came first:
 * "a consumer group that starts reading on the day groups ship would miss every
 * group created before it".
 *
 * **One name for every write to the aggregate**, exactly as `business.updated`
 * is: the listing, its privacy, its topics, its status, its membership count.
 * Every consumer reacts the same way — P21 reindexes `group_index`, P51's
 * cached group page revalidates — and six names would be six subscriptions
 * doing one thing. `payload.change` says which part moved, so a consumer that
 * does care can filter.
 *
 * **A membership change publishes too**, and that is not obvious: nothing about
 * the group's *content* moved. `memberCount` is a field of the search document
 * and `SRCH-1` sorts on it, so a join that did not reindex would leave a group
 * ranked by a number from last month.
 *
 * **A failed publish is logged and never thrown.** The write is committed by
 * the time this runs, so the API's answer is already correct; a lost event
 * costs a stale index entry until the next reindex, not a wrong group. The
 * trade `BusinessEvents`, `ProfileEvents` and `TaxonomyEvents` all make, in the
 * same words.
 *
 * **The payload carries no group content.** Not the description, not the
 * member list, not who joined — a domain event is read by consumers with no
 * business seeing any of it, and a consumer that needs the content reads the
 * group through this module's service. That matters more here than it does for
 * a business: a private group's membership is exactly the thing §10 hides.
 */

import { Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

/** Which part of the aggregate moved. */
export type GroupChangeKind =
  | 'group'
  | 'privacy'
  | 'topics'
  | 'status'
  | 'membership'
  | 'organizers'
  /** P82 · `PAGE-1`: the group's logo or its website. */
  | 'branding';

export interface GroupChange {
  readonly groupId: string;
  readonly change: GroupChangeKind;
  /** An administrator, when one caused it; otherwise the organizer or the member. */
  readonly actorId?: string | null;
  readonly byAdmin?: boolean;
}

@Injectable()
export class GroupEvents {
  private readonly logger = new Logger(GroupEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  async updated(change: GroupChange): Promise<void> {
    try {
      await this.events.publish({
        name: 'group.updated',
        actor:
          change.byAdmin === true && change.actorId != null
            ? { type: 'admin', id: change.actorId }
            : change.actorId == null
              ? { type: 'system' }
              : { type: 'user', id: change.actorId },
        subject: { type: 'group', id: change.groupId },
        payload: { groupId: change.groupId, change: change.change },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish group.updated for ${change.groupId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
