/**
 * Erasing a Meetup's guests without an account (TASK-173 · `RSVP-7`; PRD §12
 * q1262: "erased by the existing 28-day job").
 *
 * `rsvp.guest_retention_days` after a Meetup **ends**, its share-link guests —
 * a name and a sealed address, no account — are deleted. An account's guest
 * rows stay with the account (its own erasure takes them). Expired guest
 * passes lose their hash on the same pass, so nothing that could answer is
 * kept a day longer than it works.
 *
 * Run by the rsvp queue's daily retention job beside the answer sweep: the
 * same "after the event ends" clock, asked of the event module the same way
 * (`EVENT_RSVPS.factsFor`). An event that no longer exists has nothing left to
 * keep its visitors for.
 */

import { Inject, Injectable, Logger } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';
import { EVENT_RSVPS, type EventRsvpsPort } from '../../event/rsvps/event-rsvps.port.js';
import { MeetupGuestStore } from './meetup-guest.store.js';

/** Candidate events read per pass. */
export const GUEST_RETENTION_PAGE = 500;

const MS_PER_DAY = 86_400_000;
const MS_PER_MINUTE = 60_000;

export interface GuestRetentionResult {
  readonly events: number;
  readonly guests: number;
  readonly passesCleared: number;
}

@Injectable()
export class MeetupGuestRetention {
  private readonly logger = new Logger(MeetupGuestRetention.name);

  constructor(
    private readonly guests: MeetupGuestStore,
    @Inject(EVENT_RSVPS) private readonly events: EventRsvpsPort,
    private readonly config: ConfigStore,
  ) {}

  async sweep(now: Date): Promise<GuestRetentionResult> {
    const days = await this.config.get('rsvp.guest_retention_days');
    const cutoff = now.getTime() - days * MS_PER_DAY;
    let events = 0;
    let guests = 0;
    for (const eventId of await this.guests.eventsWithVisitors(GUEST_RETENTION_PAGE)) {
      // oxlint-disable-next-line no-await-in-loop -- one event at a time, in order
      const facts = await this.events.factsFor(eventId);
      const end =
        facts === undefined || facts.startsAt === null
          ? null
          : facts.startsAt.getTime() + (facts.durationMin ?? 0) * MS_PER_MINUTE;
      if (facts !== undefined && (end === null || end > cutoff)) continue;
      // oxlint-disable-next-line no-await-in-loop
      const removed = await this.guests.deleteVisitorsOf(eventId);
      events += 1;
      guests += removed;
    }
    const passesCleared = await this.guests.clearExpiredPasses(now);
    if (guests > 0)
      this.logger.log(`erased ${guests} Meetup guests without an account from ${events} events`);
    return { events, guests, passesCleared };
  }
}
