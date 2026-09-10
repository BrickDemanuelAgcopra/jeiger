/**
 * How a service pushes something onto `/ws/notifications`.
 *
 * The `CHAT_BROADCASTER` arrangement, one namespace along, and separate from it
 * for the reason PDD §14 names two namespaces rather than one: a client that
 * wants its inbox badge to move does not want every message of every
 * conversation it is in, and a client with a conversation open does not want
 * the whole notification firehose. Two namespaces, two rooms, two ports.
 *
 * P09's `notification` module owns *what* a notification is; this is only the
 * live delivery of one that already exists, which is why it takes an
 * already-rendered payload and knows nothing about templates.
 */

export interface NotificationBroadcaster {
  /** A new inbox item for one account. */
  inboxItem(userId: string, item: Readonly<Record<string, unknown>>): Promise<void>;
  /** The unread count moved. */
  unread(userId: string, count: number): Promise<void>;
}

export const NOTIFICATION_BROADCASTER = Symbol('NOTIFICATION_BROADCASTER');

/** The binding for a process with no socket server. */
export const NOOP_NOTIFICATION_BROADCASTER: NotificationBroadcaster = {
  async inboxItem(): Promise<void> {},
  async unread(): Promise<void> {},
};
