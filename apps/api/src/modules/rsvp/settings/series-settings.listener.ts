/**
 * An occurrence of a repeating event opens for RSVPs as the one it was copied
 * from did (`RSVP-1` with `EVT-8`; PRD §12 q281).
 *
 * The event module creates each new occurrence by copying an earlier one and
 * announces it as `event.published` with `payload.copiedFromEventId`. RSVP
 * settings are this module's rows, so the event module cannot copy them; this
 * listener does: capacity, guest limit and questions as they were, and the
 * opening and deadline **moved by the same distance as the start**, so "RSVPs
 * open a week before and close an hour before" stays true on every date.
 *
 * It never overwrites settings the occurrence already has, does nothing when the
 * source has none, writes `updated_by` as null (nobody chose these values for
 * this date), and **never rethrows** — a redelivered failure is a stuck message,
 * and an occurrence without settings is one an organizer can still open by hand.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DomainEventEnvelope } from '@jeiger/contracts';
import { DataSource } from 'typeorm';

import { OnDomainEvent } from '../../../infra/event-bus/on-domain-event.decorator.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import { RsvpStore } from '../rsvp.store.js';

@Injectable()
export class RsvpSeriesSettingsListener {
  private readonly logger = new Logger(RsvpSeriesSettingsListener.name);

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly store: RsvpStore,
  ) {}

  @OnDomainEvent('event.published')
  async onPublished(envelope: DomainEventEnvelope): Promise<void> {
    const sourceId = (envelope.payload as { copiedFromEventId?: unknown } | null)
      ?.copiedFromEventId;
    if (typeof sourceId !== 'string' || envelope.subject.type !== 'event') return;
    const targetId = envelope.subject.id;
    try {
      await this.copy(sourceId, targetId);
    } catch (error) {
      this.logger.error(
        `could not carry RSVP settings from ${sourceId} to ${targetId}: ` +
          (error instanceof Error ? error.message : 'unknown error'),
      );
    }
  }

  /** Answers whether settings were written. */
  async copy(sourceId: string, targetId: string): Promise<boolean> {
    const [source, target] = await Promise.all([
      this.events.factsFor(sourceId),
      this.events.factsFor(targetId),
    ]);
    if (source?.startsAt == null || target?.startsAt == null) return false;
    const shift = target.startsAt.getTime() - source.startsAt.getTime();

    return this.dataSource.transaction(async (manager) => {
      const [from, existing] = await Promise.all([
        this.store.settingsFor(sourceId, manager),
        this.store.settingsFor(targetId, manager),
      ]);
      if (from === undefined || existing !== undefined) return false;
      await this.store.saveSettings(
        {
          eventId: targetId,
          capacity: from.capacity,
          opensAt: new Date(from.opensAt.getTime() + shift),
          closesAt: new Date(from.closesAt.getTime() + shift),
          maxGuests: from.maxGuests,
          questions: from.questions,
          // P86a: an occurrence inherits the queue switch with the rest of the
          // settings — a repeating event whose first night had a waitlist and
          // whose second did not would be a rule nobody wrote.
          waitlistEnabled: from.waitlistEnabled,
          updatedBy: null,
        },
        manager,
      );
      return true;
    });
  }
}
