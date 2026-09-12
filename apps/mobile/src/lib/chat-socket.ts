/**
 * The two WebSocket namespaces, over `socket.io-client` (`SOC-1`, `INB-1`).
 *
 * ## The phone connects directly; the web app cannot
 *
 * `apps/web` relays `/ws/chat` through a Server-Sent-Events route, because the
 * browser must never hold an access token (`lib/sse.ts` and `chat-relay.ts` say
 * so). A phone has no such problem: the token is in the keychain and the socket
 * handshake carries it in `auth.token`, which is the first thing
 * `authenticateSocket` in `apps/api` looks for. So this is a direct connection,
 * and there is no relay to keep in step.
 *
 * ## What a socket may and may not do
 *
 * `CHAT_CLIENT_EVENTS` has three members — join, leave, typing — and sending a
 * message is not one of them, deliberately: *"a socket that could write would be
 * a second, thinner write path to the same table"*. So this module **listens**,
 * and `api/social.ts` posts.
 *
 * ## The token is read per connection, not captured
 *
 * `connect()` awaits `accessToken()`, which refreshes proactively. A socket
 * opened with a token that expires mid-conversation is disconnected by the
 * server; `reconnect` then runs `auth` again — which is why `auth` is a
 * *function* rather than an object. Passing `{ token }` once would reconnect
 * forever with the dead token it was born with.
 */

import {
  CHAT_CLIENT_EVENTS,
  CHAT_SERVER_EVENTS,
  MessageSchema,
  WS_NAMESPACES,
  type Message,
} from '@jeiger/contracts';
import { io, type Socket } from 'socket.io-client';

import { env } from './env';
import { accessToken } from './session/session-store';

/** What a screen subscribes with. Every handler is optional. */
export interface ChatHandlers {
  readonly onMessage?: (message: Message) => void;
  readonly onTyping?: (event: { userId: string; conversationId: string }) => void;
  readonly onConnectionChange?: (connected: boolean) => void;
}

export interface ChatConnection {
  /** Enter a conversation's room. Safe to call again after a reconnect. */
  join(conversationId: string): void;
  leave(conversationId: string): void;
  /** Tell the room this device is typing. Fire-and-forget by design. */
  typing(conversationId: string): void;
  close(): void;
}

/**
 * Open `/ws/chat`.
 *
 * Returns a handle rather than the raw `Socket`, so a screen cannot emit an
 * event the server does not accept — the three verbs above are the whole
 * client-side vocabulary.
 */
export async function connectChat(handlers: ChatHandlers): Promise<ChatConnection> {
  const socket = await connect(WS_NAMESPACES.chat);

  socket.on('connect', () => handlers.onConnectionChange?.(true));
  socket.on('disconnect', () => handlers.onConnectionChange?.(false));

  socket.on(CHAT_SERVER_EVENTS.message, (payload: unknown) => {
    // Parsed, not cast. A socket frame is the one payload nobody validates on
    // the way in — there is no HTTP status to branch on — so a shape change
    // would otherwise reach a list cell as `undefined.body`.
    const message = parseMessage(payload);
    if (message !== null) handlers.onMessage?.(message);
  });

  socket.on(CHAT_SERVER_EVENTS.typing, (payload: unknown) => {
    const event = parseTyping(payload);
    if (event !== null) handlers.onTyping?.(event);
  });

  return {
    join: (conversationId) => socket.emit(CHAT_CLIENT_EVENTS.join, { conversationId }),
    leave: (conversationId) => socket.emit(CHAT_CLIENT_EVENTS.leave, { conversationId }),
    typing: (conversationId) => socket.emit(CHAT_CLIENT_EVENTS.typing, { conversationId }),
    close: () => socket.close(),
  };
}

/**
 * Open `/ws/notifications`.
 *
 * One room per account, and the only thing it carries is "something arrived".
 * The *content* comes from `GET /me/notifications`, which is the durable list —
 * so a missed frame costs a stale badge until the next read rather than a lost
 * notification.
 */
export async function connectNotifications(onArrival: () => void): Promise<() => void> {
  const socket = await connect(WS_NAMESPACES.notifications);
  // Any event on this namespace means "re-read the inbox". Subscribing by name
  // would couple the phone to a vocabulary that is the server's to extend.
  socket.onAny(() => onArrival());
  return () => socket.close();
}

/** One authenticated socket. */
async function connect(namespace: string): Promise<Socket> {
  const origin = env().EXPO_PUBLIC_API_URL.replace(/\/+$/u, '');

  return io(`${origin}${namespace}`, {
    // WebSocket only. The XHR-polling fallback would open a long-poll per
    // reconnect against a mobile network that drops constantly, and every one
    // of them carries the bearer token again.
    transports: ['websocket'],
    /*
     * A *function*, so a reconnect re-reads the token. See the header.
     *
     * `socket.io-client`'s `auth` callback is the only asynchronous hook it
     * offers, so resolving a promise into it is the documented shape — which is
     * what `promise/no-callback-in-promise` objects to in general and is
     * correct here in particular.
     */
    auth: (callback: (payload: Record<string, unknown>) => void) => {
      void (async () => {
        const token = await accessToken();
        callback(token === null ? {} : { token });
      })();
    },
    reconnection: true,
    // A phone loses its connection in a lift and gets it back in the street;
    // the backoff has to tolerate minutes without giving up.
    reconnectionDelay: 1_000,
    reconnectionDelayMax: 30_000,
    reconnectionAttempts: Number.POSITIVE_INFINITY,
  });
}

/** A `message:new` frame, or `null` when it was not one. */
export function parseMessage(payload: unknown): Message | null {
  const parsed = MessageSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

/** A `conversation:typing` frame, or `null`. */
export function parseTyping(
  payload: unknown,
): { userId: string; conversationId: string } | null {
  if (typeof payload !== 'object' || payload === null) return null;

  const record = payload as Record<string, unknown>;
  const userId = record['userId'];
  const conversationId = record['conversationId'];
  if (typeof userId !== 'string' || typeof conversationId !== 'string') return null;

  return { userId, conversationId };
}
