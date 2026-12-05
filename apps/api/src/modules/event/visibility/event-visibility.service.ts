/**
 * Public, unlisted or private — TASK-258b (`EVT-24`, `EVT-1`; PRD §12 q1486,
 * owner 2026-12-04).
 *
 * Reading is for anybody who may see the event. Writing is its editors', on a
 * draft or a published event, like any other edit of an event already made,
 * and announces `event.updated` so the search index reloads the event (and
 * drops it when it is no longer public).
 */

import { Injectable } from '@nestjs/common';
import type { EventVisibilityView, EventVisibilityWrite } from '@jeiger/contracts';

import { EventAccess } from '../access/event-access.service.js';
import { EventRejectedError } from '../event-errors.js';
import { EventEvents } from '../event.events.js';
import { EventVisibilityStore } from './event-visibility.store.js';

@Injectable()
export class EventVisibilityService {
  constructor(
    private readonly access: EventAccess,
    private readonly store: EventVisibilityStore,
    private readonly announcer: EventEvents,
  ) {}

  async read(viewerId: string | null, eventId: string): Promise<EventVisibilityView> {
    await this.access.loadVisible(viewerId, eventId);
    return { visibility: await this.store.of(eventId) };
  }

  /** The caller parsed `input` with `EventVisibilityWriteSchema`. */
  async write(
    userId: string,
    eventId: string,
    input: EventVisibilityWrite,
  ): Promise<EventVisibilityView> {
    const event = await this.access.loadEditable(userId, eventId);
    if (event.status !== 'draft' && event.status !== 'published') {
      throw new EventRejectedError(
        'illegal_transition',
        `A ${event.status} event cannot be edited. Restore it first.`,
      );
    }
    await this.store.set(eventId, input.visibility, userId);
    await this.announcer.updated({
      eventId,
      actorId: userId,
      groupId: event.groupId,
      change: 'details',
    });
    return { visibility: await this.store.of(eventId) };
  }
}
