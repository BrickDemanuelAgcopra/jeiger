/**
 * Keeps a Zoom meeting JEIGER created in step with its event (`EVT-8`).
 *
 * | Event | Effect |
 * |---|---|
 * | `event.updated` (`schedule` or `details`) | the meeting's topic, start, zone and duration are sent again |
 * | `event.cancelled` | the meeting is deleted |
 *
 * Idempotent — sending the same schedule twice changes nothing, deleting twice
 * finds nothing — and **it never rethrows**, for the reason
 * `RsvpEventChangeListener` gives: a redelivered failure that will not change is
 * a message stuck for ever. An event with no created meeting costs one row read.
 */

import { Injectable, Logger } from '@nestjs/common';
import type { DomainEventEnvelope } from '@jeiger/contracts';

import { OnDomainEvent } from '../../../../infra/event-bus/on-domain-event.decorator.js';
import { ZoomMeetings } from './zoom-meetings.service.js';

const MEETING_CHANGES: ReadonlySet<string> = new Set(['schedule', 'details']);

@Injectable()
export class ZoomMeetingListener {
  private readonly logger = new Logger(ZoomMeetingListener.name);

  constructor(private readonly meetings: ZoomMeetings) {}

  @OnDomainEvent('event.updated')
  async onUpdated(envelope: DomainEventEnvelope): Promise<void> {
    const change = (envelope.payload as { change?: unknown } | null)?.change;
    if (typeof change !== 'string' || !MEETING_CHANGES.has(change)) return;
    await this.run(envelope, async (eventId) => this.meetings.syncSchedule(eventId));
  }

  @OnDomainEvent('event.cancelled')
  async onCancelled(envelope: DomainEventEnvelope): Promise<void> {
    await this.run(envelope, async (eventId) => this.meetings.removeFor(eventId));
  }

  private async run(
    envelope: DomainEventEnvelope,
    work: (eventId: string) => Promise<unknown>,
  ): Promise<void> {
    const eventId = envelope.subject.type === 'event' ? envelope.subject.id : undefined;
    if (eventId === undefined) return;
    try {
      await work(eventId);
    } catch (error) {
      this.logger.error(
        `could not follow ${envelope.name} for ${eventId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }
}
