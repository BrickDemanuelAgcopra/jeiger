/**
 * `profile.updated` — the CDC event PDD §11 already names.
 *
 * One name for every write to the aggregate: the unified columns, an answer, a
 * visibility, a badge, a Spotify connection. Every consumer of it reacts the
 * same way — P21 reindexes `people_index`, P28's cached profile page
 * revalidates, P65's candidate generation re-scores — and five names would be
 * five subscriptions doing one thing. `payload.change` says which half moved,
 * so a consumer that does care can filter.
 *
 * **A failed publish is logged and never thrown.** The write is committed by
 * the time this runs, so the API's answer is already correct; a lost event
 * costs a stale index entry until the next reindex, not a wrong profile. The
 * trade `TaxonomyEvents`, `PlanService` and `DatingModeService` all make, in
 * the same words.
 *
 * **The payload carries no profile content.** Not the bio, not an answer, not
 * a birthdate — a domain event is read by consumers with no business seeing
 * personal data, and the Redis stream is not a place to put a dating profile.
 * A consumer that needs the content reads the profile.
 */

import { Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

/** Which half of the aggregate moved. */
// P70 adds `travel`: a Travel Mode destination moves the dater's people document.
export type ProfileChangeKind = 'profile' | 'field' | 'visibility' | 'badge' | 'spotify' | 'travel';

export interface ProfileChange {
  readonly userId: string;
  readonly change: ProfileChangeKind;
  /** An administrator, when one caused it; otherwise the account itself. */
  readonly actorId?: string | null;
  readonly byAdmin?: boolean;
  /**
   * A key, never a value — `field: 'ethnicity'` says a consumer should re-read,
   * and does not disclose what was written.
   */
  readonly subjectKey?: string;
}

@Injectable()
export class ProfileEvents {
  private readonly logger = new Logger(ProfileEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  async publish(change: ProfileChange): Promise<void> {
    try {
      await this.events.publish({
        name: 'profile.updated',
        actor:
          change.byAdmin === true && change.actorId != null
            ? { type: 'admin', id: change.actorId }
            : { type: 'user', id: change.userId },
        subject: { type: 'profile', id: change.userId },
        payload: {
          userId: change.userId,
          change: change.change,
          ...(change.subjectKey === undefined ? {} : { key: change.subjectKey }),
        },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish profile.updated for ${change.userId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
