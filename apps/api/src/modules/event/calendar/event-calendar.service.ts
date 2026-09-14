/**
 * Feature map §11's personal calendar: "attending / hosting / saved / past".
 *
 * Three of the four are answered from the rows P43 owns, each in one query
 * (`EventStore.hosting`, `attending`, `past`):
 *
 * | list | what is on it |
 * |---|---|
 * | `hosting` | events this account organizes or hosts, draft or published, not yet ended |
 * | `attending` | published events this account is a participant of, not yet ended |
 * | `past` | anything of the above that has ended, most recent first |
 *
 * **`saved`** (P49, `EVT-9`) lists published and cancelled events this account
 * saved that have not ended. P43 answered it with an empty page marked
 * `pending: 'P49'` (PRD §12 q226); the marker is gone. A saved event the account
 * may no longer see — its group went private, say — is left off the page rather
 * than shown, so `total` can exceed what the pages add up to (q277).
 *
 * **Attending has two sources.** Participants are this module's; P48's RSVPs
 * are `modules/rsvp`'s and arrive through `EventAttendanceRegistry` as a list of
 * event ids, which `attending` and `past` match alongside the participants.
 */

import { Injectable } from '@nestjs/common';
import type { EventCalendarList } from '@jeiger/contracts';

import type { EventRow } from '../entities/event.entity.js';
import { EventAccess } from '../access/event-access.service.js';
import { EventStore } from '../event.store.js';
import { EventAttendanceRegistry } from './event-attendance.registry.js';

export interface CalendarPage {
  readonly items: EventRow[];
  readonly total: number;
  /** Set when the list is a later prompt's to fill. */
  readonly pending?: string;
}

@Injectable()
export class EventCalendarService {
  constructor(
    private readonly store: EventStore,
    private readonly attendance: EventAttendanceRegistry,
    private readonly access: EventAccess,
  ) {}

  async list(
    userId: string,
    list: EventCalendarList,
    limit: number,
    offset: number,
    now: Date = new Date(),
  ): Promise<CalendarPage> {
    const query = { userId, now, limit, offset };
    switch (list) {
      case 'hosting': {
        return this.store.hosting(query);
      }
      case 'attending': {
        return this.store.attending({
          ...query,
          attendedEventIds: await this.attendance.eventIdsFor(userId),
        });
      }
      case 'past': {
        return this.store.past({
          ...query,
          attendedEventIds: await this.attendance.eventIdsFor(userId),
        });
      }
      case 'saved': {
        const page = await this.store.saved(query);
        const visible = await Promise.all(
          page.items.map(async (row) => this.access.canView(userId, row)),
        );
        return { items: page.items.filter((_row, index) => visible[index]), total: page.total };
      }
    }
  }
}
