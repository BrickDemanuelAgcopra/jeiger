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
 * **`saved` answers an empty page marked `pending: 'P49'`.** Saving an event is
 * `EVT-9`, which is P49's, and an empty list with no marker would read as
 * "you have saved nothing" to a person who has not yet been able to save
 * anything. The marker lets a client hide the tab instead (PRD §12 q226).
 *
 * **Attending is participants only, today.** P48's RSVPs are the other way a
 * person attends, and they become a second source here when they exist.
 */

import { Injectable } from '@nestjs/common';
import type { EventCalendarList } from '@jeiger/contracts';

import type { EventRow } from '../entities/event.entity.js';
import { EventStore } from '../event.store.js';

export interface CalendarPage {
  readonly items: EventRow[];
  readonly total: number;
  /** Set when the list is a later prompt's to fill. */
  readonly pending?: string;
}

@Injectable()
export class EventCalendarService {
  constructor(private readonly store: EventStore) {}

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
        return this.store.attending(query);
      }
      case 'past': {
        return this.store.past(query);
      }
      case 'saved': {
        return { items: [], total: 0, pending: 'P49' };
      }
    }
  }
}
