/**
 * `EVENT_SEND_PUBLICATION`, answered from `EventService` (TASK-170 · `EVT-12`).
 * See the port for why a send needs a publish that can be taken back.
 */

import { Injectable, Logger } from '@nestjs/common';

import { translateEventError } from '../event-errors.js';
import { EventService } from '../lifecycle/event.service.js';
import { EventStore } from '../event.store.js';
import { EventSeriesService } from '../recurrence/event-series.service.js';
import type {
  EventSendPublicationPort,
  HeldPublish,
  SendPublicationActor,
} from './event-send-publication.port.js';

@Injectable()
export class EventSendPublicationProvider implements EventSendPublicationPort {
  private readonly logger = new Logger(EventSendPublicationProvider.name);

  constructor(
    private readonly events: EventService,
    private readonly store: EventStore,
    private readonly series: EventSeriesService,
  ) {}

  async publishForSend(actor: SendPublicationActor, eventId: string): Promise<HeldPublish> {
    const published = await translateEventError(async () =>
      this.events.publishForSend({ userId: actor.userId, entitlement: actor.entitlement }, eventId),
    );
    if (published.publishedAt === null) {
      // `publishHeld` always writes the instant; a row without one is not ours to revert.
      throw new Error(`event ${eventId} published without a publishedAt`);
    }
    return { eventId, publishedAt: published.publishedAt };
  }

  async announce(userId: string, held: HeldPublish): Promise<void> {
    try {
      const row = await this.store.findById(held.eventId);
      if (row?.status !== 'published') return;
      await this.events.announceHeldPublish(userId, row);
      // What `POST …/publish` does after a publish; never fails it.
      await this.series.afterPublish(row);
    } catch (error) {
      this.logger.warn(
        `announcing the held publish of ${held.eventId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async revert(userId: string, held: HeldPublish): Promise<boolean> {
    try {
      return await this.events.revertHeldPublish(userId, held.eventId, held.publishedAt);
    } catch (error) {
      this.logger.error(
        `reverting the held publish of ${held.eventId} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      return false;
    }
  }
}
