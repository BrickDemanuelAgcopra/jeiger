'use client';

import { useEffect, useRef, useState } from 'react';
import type { InboxItem, Message, ReadReceiptEvent, TypingEvent } from '@jeiger/contracts';

/**
 * Live messages, read receipts and inbox items, over SSE (`SOC-1`).
 *
 * The browser holds no token, so it cannot open `/ws/chat`. `GET /api/chat/stream`
 * reads the `HttpOnly` cookie, opens the socket server-side and relays what
 * arrives — see `lib/server/chat-relay.ts` for why that is the shape.
 *
 * ## `EventSource` reconnects on its own, and that is the point
 *
 * A dropped stream is retried by the browser at the interval the server sent as
 * `retry:`, with no code here. Each reconnection re-reads the cookie, so a
 * session that expired in the meantime produces a stream that says
 * `relay:closed` rather than one that quietly delivers nothing.
 *
 * The one thing this must not do is reconnect *itself* on top of that: two
 * reconnection mechanisms produce a doubling storm the moment the API is down.
 * So the effect opens exactly one `EventSource` and closes it on unmount.
 *
 * ## Typing arrives; it is never sent
 *
 * The relay is receive-only. Sending would mean a second request reaching the
 * socket this one opened, and there is no honest way to do that across
 * replicas — see the relay's header. So a typing indicator renders whatever
 * another client sends and this app contributes nothing to it.
 */

/** Mirrors `RELAY_EVENTS` in `lib/server/chat-relay.ts`. */
const EVENTS = {
  message: 'message:new',
  messageUpdated: 'message:updated',
  typing: 'conversation:typing',
  read: 'conversation:read',
  inbox: 'inbox:new',
  unread: 'inbox:unread',
  open: 'relay:open',
  closed: 'relay:closed',
} as const;

export interface ChatStreamHandlers {
  onMessage?: (message: Message) => void;
  onMessageUpdated?: (message: Message) => void;
  onTyping?: (event: TypingEvent) => void;
  onRead?: (event: ReadReceiptEvent) => void;
  onInboxItem?: (item: InboxItem) => void;
  onUnreadCount?: (count: number) => void;
}

export interface ChatStreamState {
  /** Whether the upstream socket is up. Drives the "reconnecting" line. */
  readonly connected: boolean;
}

/**
 * Subscribe to the stream.
 *
 * `conversationId` joins that thread's room, which is what makes typing and
 * read receipts arrive — new messages arrive regardless, because the gateway
 * puts every socket in its own account's room.
 */
export function useChatStream(
  handlers: ChatStreamHandlers,
  conversationId?: string,
): ChatStreamState {
  const [connected, setConnected] = useState(false);

  /*
   * The handlers are held in a ref and the effect depends only on
   * `conversationId`. A parent that re-creates its callbacks every render —
   * which is every parent that does not memoise — would otherwise tear the
   * stream down and open a new one on each render, and the reconnection would
   * look like flapping rather than like a bug.
   *
   * The ref is updated in an effect rather than during render: a render can be
   * discarded or replayed, and a ref written during one that never commits
   * would leave the stream calling a handler from a render that did not happen.
   */
  const latest = useRef(handlers);
  useEffect(() => {
    latest.current = handlers;
  }, [handlers]);

  useEffect(() => {
    const url =
      conversationId === undefined
        ? '/api/chat/stream'
        : `/api/chat/stream?conversationId=${encodeURIComponent(conversationId)}`;

    const source = new EventSource(url);

    const parse = <T,>(event: MessageEvent<string>): T | undefined => {
      try {
        return JSON.parse(event.data) as T;
      } catch {
        // A frame this build does not understand. Dropping it is right: the
        // page re-reads from REST on its next navigation either way.
        return undefined;
      }
    };

    const on = <T,>(name: string, handle: (payload: T) => void): void => {
      source.addEventListener(name, (event) => {
        const payload = parse<T>(event as MessageEvent<string>);
        if (payload !== undefined) handle(payload);
      });
    };

    source.addEventListener(EVENTS.open, () => {
      setConnected(true);
    });
    source.addEventListener(EVENTS.closed, () => {
      setConnected(false);
    });
    // The transport itself failed. `EventSource` will retry; this only reports.
    source.addEventListener('error', () => {
      setConnected(false);
    });

    on<Message>(EVENTS.message, (message) => latest.current.onMessage?.(message));
    on<Message>(EVENTS.messageUpdated, (message) => latest.current.onMessageUpdated?.(message));
    on<TypingEvent>(EVENTS.typing, (event) => latest.current.onTyping?.(event));
    on<ReadReceiptEvent>(EVENTS.read, (event) => latest.current.onRead?.(event));
    on<InboxItem>(EVENTS.inbox, (item) => latest.current.onInboxItem?.(item));
    on<{ count: number }>(EVENTS.unread, (payload) =>
      latest.current.onUnreadCount?.(payload.count),
    );

    return () => {
      source.close();
    };
  }, [conversationId]);

  return { connected };
}
