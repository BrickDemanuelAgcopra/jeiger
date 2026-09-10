/**
 * How a service tells the `/ws/chat` gateway that something happened.
 *
 * The dependency has to point this way. `MessageService` writes a message and
 * every open socket in that conversation has to hear about it; the gateway, for
 * its part, needs `ConversationService` to decide whether a socket may join a
 * room. A direct injection in both directions is a module cycle Nest resolves
 * with `forwardRef`, which works and hides the arrow — so instead the gateway
 * *implements* this and is bound to the token, and the services depend on three
 * methods that do not mention Socket.IO.
 *
 * Two consequences worth having:
 *
 *  - A unit test of `MessageService` supplies three no-ops instead of a running
 *    WebSocket server.
 *  - `api-worker`, which drains the retention queue and holds no gateway, binds
 *    a no-op implementation. A worker publishing to sockets nobody is connected
 *    to would be a silent no-op anyway; making it an explicit one is what stops
 *    somebody wiring a second Socket.IO server into a process that has no HTTP
 *    listener.
 *
 * Every method is fire-and-forget by contract: a broadcast that fails must not
 * fail the write that caused it, because the message is already durable and the
 * client will see it on its next fetch.
 */

import type { Message, ReadReceiptEvent, TypingEvent } from '@jeiger/contracts';

export interface ChatBroadcaster {
  /** A new message, to everyone in the conversation's room. */
  messageCreated(conversationId: string, message: Message): Promise<void>;
  /** A message edited or deleted, so an open client can redraw the bubble. */
  messageUpdated(conversationId: string, message: Message): Promise<void>;
  /** Somebody read up to a point. */
  readReceipt(receipt: ReadReceiptEvent): Promise<void>;
  /** Somebody is typing. Never persisted, never logged. */
  typing(event: TypingEvent): Promise<void>;
}

export const CHAT_BROADCASTER = Symbol('CHAT_BROADCASTER');

/**
 * The binding for a process with no socket server — `api-worker`.
 *
 * Explicit rather than `undefined`-and-a-null-check, so a caller never has to
 * ask whether broadcasting is available.
 */
export const NOOP_CHAT_BROADCASTER: ChatBroadcaster = {
  async messageCreated(): Promise<void> {},
  async messageUpdated(): Promise<void> {},
  async readReceipt(): Promise<void> {},
  async typing(): Promise<void> {},
};
