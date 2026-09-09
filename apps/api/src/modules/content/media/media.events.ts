/**
 * The two events this module publishes (`MED-1`).
 *
 * `media.updated` is CDC: a business, product, group or event carries its
 * gallery into the search index (P21) and into a cached page (P28/P29), and
 * both have to know when a photo was approved, rejected, reordered or removed.
 * One name for all of those, as `taxonomy.updated` is one name for six tables —
 * `payload.action` is what a consumer that cares filters on.
 *
 * `media.reported` goes somewhere else entirely: feature map §17's Super Admin
 * column routes a reported image into Trust & Safety, and P25 opens a case from
 * it. Folding the two together would wake the indexer for every report and make
 * the case queue filter every reorder.
 *
 * **A failed publish is logged and never thrown**, the trade every other
 * publisher in this repository makes: the write is already committed, so the
 * API's answer is correct; a lost event costs a stale index entry until the
 * next reindex, not a wrong write. The one place that would be unacceptable is
 * the report — a complaint nobody hears is not a stale cache — so the *row* is
 * written first and is what P25 backfills from.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { MediaOwnerType } from '@jeiger/contracts';

import {
  EventBusPublisher,
  type PublishDomainEvent,
} from '../../../infra/event-bus/event-bus.publisher.js';

export type MediaAction =
  | 'created'
  | 'updated'
  | 'approved'
  | 'rejected'
  | 'reordered'
  | 'deleted'
  | 'transcoded';

export interface MediaChange {
  readonly mediaId: string;
  readonly ownerType: MediaOwnerType;
  readonly ownerId: string;
  readonly action: MediaAction;
  /** `null` for the transcode worker and the nightly sweeps. */
  readonly actorId: string | null;
  readonly actorType?: 'user' | 'admin' | 'system';
}

export interface MediaReportedEvent {
  readonly mediaId: string;
  readonly ownerType: MediaOwnerType;
  readonly ownerId: string;
  readonly reporterId: string;
  readonly reason: string;
  /** How many distinct people have now reported it — P25's first triage signal. */
  readonly reportCount: number;
}

@Injectable()
export class MediaEvents {
  private readonly logger = new Logger(MediaEvents.name);

  constructor(private readonly events: EventBusPublisher) {}

  async changed(change: MediaChange): Promise<void> {
    await this.publish('media.updated', {
      actor:
        change.actorId === null
          ? { type: 'system' as const }
          : { type: change.actorType ?? ('user' as const), id: change.actorId },
      subject: { type: 'media', id: change.mediaId },
      payload: {
        action: change.action,
        mediaId: change.mediaId,
        ownerType: change.ownerType,
        ownerId: change.ownerId,
      },
    });
  }

  async reported(event: MediaReportedEvent): Promise<void> {
    await this.publish('media.reported', {
      actor: { type: 'user' as const, id: event.reporterId },
      subject: { type: 'media', id: event.mediaId },
      payload: {
        mediaId: event.mediaId,
        ownerType: event.ownerType,
        ownerId: event.ownerId,
        reporterId: event.reporterId,
        reason: event.reason,
        reportCount: event.reportCount,
      },
    });
  }

  private async publish(
    name: 'media.updated' | 'media.reported',
    input: Omit<PublishDomainEvent, 'name'>,
  ): Promise<void> {
    try {
      await this.events.publish({ name, ...input });
    } catch (error) {
      this.logger.error(
        `Could not publish ${name}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
