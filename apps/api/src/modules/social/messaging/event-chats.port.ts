/**
 * `EVENT_CHATS` — the conversation about one event (`EVT-9`, `SOC-4`; feature
 * map §11 "Event … chat", §19 "event chat"; P50 · TASK-050; ADR-058).
 *
 * `CONVERSATION_KINDS` has carried `event` since P24 with the note "P50's event
 * chat. Catalogued, not creatable" — because a chat created over HTTP would have
 * none of the event's rules attached to it. This port is where those rules
 * attach: `modules/event` decides **who may be in the chat** (the attendees)
 * and this module only stores the thread, the `BUSINESS_THREADS` split.
 *
 * - **One chat per event**, keyed on `(subject_type 'event', subject_id)` —
 *   `conversations_subject_key` makes a concurrent open one thread.
 * - **Everybody is a `member`**, the organizer included. An `owner` may add
 *   people over `POST /conversations/:id/participants`, and that route knows
 *   nothing about attendance; nobody holding the role is how the chat's
 *   membership stays the event module's decision.
 * - Messages go through `/conversations/:id/messages` like any other thread,
 *   with its restrictions, blocks, rate limits and moderation.
 */

export interface EventChatsPort {
  /**
   * Put this person in the event's chat, opening the chat if it does not exist.
   * Idempotent; a person who left or was removed is put back.
   */
  join(input: {
    readonly eventId: string;
    readonly title: string;
    readonly userId: string;
  }): Promise<{ readonly conversationId: string; readonly created: boolean }>;

  /** Take this person out of the event's chat. No chat, or not in it, is not an error. */
  remove(eventId: string, userId: string): Promise<void>;

  /** Delete the chat and its messages (retention). Returns false when there was none. */
  deleteFor(eventId: string): Promise<boolean>;
}

export const EVENT_CHATS = Symbol.for('jeiger:social:event-chats');

/** The `subject_type` an event chat is filed under. */
export const EVENT_CHAT_SUBJECT = 'event';
