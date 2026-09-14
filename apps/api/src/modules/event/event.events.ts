/**
 * `event.published`, `event.updated` and `event.cancelled` — the three
 * publication events P43 emits (PDD §11, `EVT-3`).
 *
 * `event.published` has been in `DOMAIN_EVENT_NAMES` since P21 with the
 * indexer subscribed to it and nothing publishing. `event.cancelled` was
 * catalogued for PDD §8's lifecycle. `event.updated` is P43's, for every write
 * to an event that is already live.
 *
 * **Only a published-or-later event publishes.** A draft is somebody's
 * unfinished form, and an event about it would wake the indexer to delete a
 * document that was never written. Archive and restore publish `event.updated`,
 * because the index has to drop or restore the document.
 *
 * **A failed publish is logged and never thrown**, and **the payload carries no
 * event content**, for the reasons `GroupEvents` records in the same words.
 */

import { Injectable, Logger } from '@nestjs/common';

import { EventBusPublisher } from '../../infra/event-bus/event-bus.publisher.js';

export type EventChangeKind =
  'details' | 'schedule' | 'themes' | 'hosts' | 'participants' | 'status';

export interface EventChange {
  readonly eventId: string;
  readonly actorId: string | null;
  readonly groupId?: string | null;
}

@Injectable()
export class EventEvents {
  private readonly logger = new Logger(EventEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  /**
   * `seriesId` and `copiedFromEventId` (P49) are set on an occurrence the
   * materialiser created, so a module that keeps per-event settings (the RSVP
   * window and capacity) can carry them over from the occurrence it was copied
   * from without reading this module's tables.
   */
  async published(
    change: EventChange & {
      readonly seriesId?: string;
      readonly copiedFromEventId?: string;
    },
  ): Promise<void> {
    await this.publish('event.published', change, {
      ...(change.seriesId === undefined ? {} : { seriesId: change.seriesId }),
      ...(change.copiedFromEventId === undefined
        ? {}
        : { copiedFromEventId: change.copiedFromEventId }),
    });
  }

  /**
   * `reverifyVenue` (P47) is set only by an approved counter-proposal that moved
   * the venue while `event.counter.auto_reverify_venue` is on: the venue booking
   * then asks the new venue at once instead of waiting for its trigger point.
   */
  async updated(
    change: EventChange & { readonly change: EventChangeKind; readonly reverifyVenue?: boolean },
  ): Promise<void> {
    await this.publish('event.updated', change, {
      change: change.change,
      ...(change.reverifyVenue === true ? { reverifyVenue: true } : {}),
    });
  }

  async cancelled(change: EventChange): Promise<void> {
    await this.publish('event.cancelled', change, {});
  }

  private async publish(
    name: 'event.published' | 'event.updated' | 'event.cancelled',
    change: EventChange,
    extra: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.events.publish({
        name,
        actor: change.actorId === null ? { type: 'system' } : { type: 'user', id: change.actorId },
        subject: { type: 'event', id: change.eventId },
        payload: { eventId: change.eventId, groupId: change.groupId ?? null, ...extra },
      });
    } catch (error) {
      this.logger.error(
        `failed to publish ${name} for ${change.eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
