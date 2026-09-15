/**
 * The event chat (`EVT-9`, `SOC-4`; feature map §11 "Event … chat", §19 "event
 * chat", Super Admin "chat retention"; P50 · TASK-050; ADR-058).
 *
 * The conversation is `modules/social`'s (`EVENT_CHATS`, kind `event`); **who
 * may be in it is decided here**, because it is a question about the event:
 *
 * - **Joining** (`POST /events/:eventId/chat`) needs a published event the
 *   caller may see, `event.chat_enabled`, and `EventAttendees.isAttending` — a
 *   Yes/Maybe RSVP, an accepted invitation, or running the event. The first
 *   attendee to join opens the chat; everybody after is added to it.
 * - **Leaving attendance** takes somebody out: `RsvpChatListener` removes an
 *   RSVP that moved to `not_going` or `removed`, unless they still attend
 *   another way (an organizer who un-RSVPs is still the organizer).
 * - **Retention** deletes the chat `event.chat_retention_days` after the event
 *   ends (`EventContentRetentionProcessor`); unset keeps it.
 *
 * Membership is joined on demand rather than copied from the attendee list when
 * the event is published, so nobody is put into a conversation they did not
 * ask to be in (q289).
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';

import { ConfigStore } from '../../config/config-store.service.js';
import type { Principal } from '../../identity/identity.types.js';
import { EVENT_CHATS, type EventChatsPort } from '../../social/messaging/event-chats.port.js';
import { EventAccess } from '../access/event-access.service.js';
import { EventAttendees } from '../attendees/event-attendees.service.js';
import { EventCommentStore } from '../comments/event-comment.store.js';
import { EventRejectedError } from '../event-errors.js';
import { EventStore } from '../event.store.js';
import { EventConfigContext } from '../lifecycle/event-config-context.js';

@Injectable()
export class EventChats {
  private readonly logger = new Logger(EventChats.name);

  constructor(
    private readonly access: EventAccess,
    private readonly attendees: EventAttendees,
    private readonly events: EventStore,
    private readonly store: EventCommentStore,
    private readonly config: ConfigStore,
    private readonly contexts: EventConfigContext,
    @Optional() @Inject(EVENT_CHATS) private readonly chats?: EventChatsPort,
  ) {}

  async join(
    principal: Principal,
    eventId: string,
  ): Promise<{ readonly conversationId: string; readonly created: boolean }> {
    const event = await this.access.loadVisible(principal.id, eventId);
    const context = await this.contexts.forLocation(event.locationId);
    if (!(await this.config.get('event.chat_enabled', context))) {
      throw new EventRejectedError('not_permitted', 'Event chats are switched off here.');
    }
    if (event.status !== 'published') {
      throw new EventRejectedError(
        'illegal_transition',
        `A ${event.status} event has no chat to join.`,
      );
    }
    if (!(await this.attendees.isAttending(principal.id, event))) {
      throw new EventRejectedError(
        'not_permitted',
        'The chat is for people attending. RSVP to join it.',
      );
    }
    if (this.chats === undefined) {
      throw new EventRejectedError('not_permitted', 'The chat is unavailable in this process.');
    }

    const joined = await this.chats.join({
      eventId: event.id,
      title: event.title ?? 'Event chat',
      userId: principal.id,
    });
    await this.store.recordChat(event.id, joined.conversationId);
    return joined;
  }

  /** Take somebody who no longer attends out of the chat. */
  async leaveIfNotAttending(eventId: string, userId: string): Promise<boolean> {
    if (this.chats === undefined) return false;
    if ((await this.store.chatFor(eventId)) === undefined) return false;
    const event = await this.events.findById(eventId);
    if (event !== undefined && (await this.attendees.isAttending(userId, event))) return false;
    await this.chats.remove(eventId, userId);
    return true;
  }

  /** Retention: delete an event's chat. */
  async deleteFor(eventId: string): Promise<boolean> {
    if (this.chats === undefined) {
      this.logger.warn('EVENT_CHATS is absent from this process; chat retention skipped');
      return false;
    }
    const deleted = await this.chats.deleteFor(eventId);
    await this.store.forgetChat(eventId);
    return deleted;
  }
}
