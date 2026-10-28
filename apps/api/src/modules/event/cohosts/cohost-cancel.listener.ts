/**
 * PRD EVT-14: "a cancel notifies the creator" (TASK-171).
 *
 * `EventService.cancel` lets any editor cancel, and an accepted co-host is an
 * editor; it publishes `event.cancelled` and writes `cancelled_by`. This
 * listener reads the row back and tells the creator when the person who
 * cancelled is an **accepted co-host** — not when the creator did it, and not
 * when a group's organizer did (that is not a co-host's cancel, and the copy
 * says co-host). The attendees' own notice is the saved-event and RSVP
 * listeners' business, unchanged.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { FlagsService } from '../../flags/flags.service.js';
import { EventStore } from '../event.store.js';
import { CohostAnnouncer } from './cohost-announcer.js';
import { EventCohostStore } from './event-cohost.store.js';

@Injectable()
export class CohostCancelListener {
  private readonly logger = new Logger(CohostCancelListener.name);

  constructor(
    private readonly store: EventStore,
    private readonly cohosts: EventCohostStore,
    private readonly flags: FlagsService,
    private readonly announcer: CohostAnnouncer,
  ) {}

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    const eventId = envelope.subject.type === 'event' ? envelope.subject.id : undefined;
    if (eventId === undefined) return;
    try {
      const event = await this.store.findById(eventId);
      if (event?.type !== 'meetup' || event.status !== 'cancelled') return;
      const by = event.cancelledBy;
      if (by === null || by === event.organizerUserId) return;
      if (!(await this.flags.isOn('meetup_cohosts'))) return;
      if (!(await this.cohosts.isAccepted(eventId, by))) return;
      await this.announcer.cancelledByCohost(event, by, event.cancelReason);
    } catch (error) {
      this.logger.warn(
        `could not tell the creator of ${eventId} about a co-host's cancel: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
  }
}
