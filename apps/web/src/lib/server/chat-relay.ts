import 'server-only';

/**
 * The bridge between `/ws/chat` and a browser that holds no token (`SOC-1`).
 *
 * ## Why this exists at all
 *
 * `ChatGateway` authenticates from `handshake.auth.token`, and ADR-035's whole
 * point is that an access token never reaches script. Those two are only
 * compatible if something with the cookie opens the socket, and that something
 * is this process: the route handler reads the `HttpOnly` cookie, connects
 * here, and relays what arrives to the browser as Server-Sent Events.
 *
 * The alternative — minting a short-lived token for the browser — would have
 * put a bearer credential in JS memory on every page with a thread open, which
 * is the thing the BFF was built to avoid.
 *
 * ## One socket per viewer, not per thread
 *
 * `ChatGateway.handleConnection` joins `userRoom(principal.id)` on connect, and
 * `messageCreated` emits to the conversation room **and** to each participant's
 * own room. So a single connection already receives `message:new` for every
 * conversation the viewer is in — which is how an unread badge moves without
 * subscribing to every thread.
 *
 * Joining a conversation room is needed only for the two events that are
 * room-only: `conversation:typing` and `conversation:read`. That is what
 * `conversationId` is for, and why it is optional.
 *
 * ## Both namespaces, one stream
 *
 * `/ws/notifications` carries `inbox:new` and `inbox:unread` to the same user
 * room. Relaying both down one SSE response means a page holds one `EventSource`
 * rather than two, and `EventSource`'s per-origin connection limit is six.
 *
 * ## What the gateway does *not* emit
 *
 * There is no `ready` event — the P24 integration test's fake server emits one,
 * the real gateway does not. Readiness is socket.io's own `connect`, and an
 * authentication failure arrives as `disconnect` with no explanation, because
 * every failure there is deliberately indistinguishable.
 *
 * ## The relay is receive-only, and typing is the reason
 *
 * `conversation:typing` is the one client-to-server event a web page would have
 * anything to say on, and this app **receives it and never sends it**.
 *
 * Sending would mean a second request — a `POST` — reaching the socket that
 * *this* request opened, and there is no honest way to do that: a module-level
 * map keyed by stream id works in one process and silently misses across pods,
 * and opening a fresh socket per keystroke is a connection per debounce. A
 * typing indicator that works on one replica and not another is worse than
 * none, because nothing says which you got.
 *
 * So the indicator renders whatever arrives — from `apps/mobile` (P34), or
 * from web once there is a mechanism worth building — and web sends nothing.
 * Recorded in PRD §12.
 *
 * ## A second scope: calls (TASK-104b)
 *
 * `/ws/chat` also carries call control outward (`call:incoming` to the
 * callee's sockets, `call:updated` to both parties'; ADR-156 §4). The consumer
 * layout's `CallProvider` listens for those on every page where calling is
 * open, so `scope: 'calls'` opens the chat namespace **alone**, joins no
 * conversation and forwards only the two call events — a page with a thread
 * open holds this stream beside its chat one rather than every page holding
 * the notifications socket too.
 */

import { io, type Socket } from 'socket.io-client';
import {
  CALL_SERVER_EVENTS,
  CHAT_CLIENT_EVENTS,
  CHAT_SERVER_EVENTS,
  NOTIFICATION_SERVER_EVENTS,
  WS_NAMESPACES,
} from '@jeiger/contracts';

import { serverEnv } from '@/lib/server/env';

/** What the relay forwards, and the only names the browser hook knows. */
export const RELAY_EVENTS = {
  message: CHAT_SERVER_EVENTS.message,
  messageUpdated: CHAT_SERVER_EVENTS.messageUpdated,
  typing: CHAT_SERVER_EVENTS.typing,
  read: CHAT_SERVER_EVENTS.read,
  inbox: NOTIFICATION_SERVER_EVENTS.inbox,
  unread: NOTIFICATION_SERVER_EVENTS.unread,
  /** `scope: 'calls'` only. A ring, forwarded with the caller's name (`RelayedIncomingCall`). */
  callIncoming: CALL_SERVER_EVENTS.incoming,
  /** `scope: 'calls'` only. A call moved; the payload is the `Call`. */
  callUpdated: CALL_SERVER_EVENTS.updated,
  /** Ours, not the gateway's: the stream is up and has joined what it can. */
  open: 'relay:open',
  /** Ours: the upstream went away. The browser reconnects on its own. */
  closed: 'relay:closed',
} as const;

export type RelayEvent = (typeof RELAY_EVENTS)[keyof typeof RELAY_EVENTS];

/** A relayed event on its way to the browser. */
export interface RelayFrame {
  readonly event: RelayEvent;
  readonly data: unknown;
}

export interface RelayOptions {
  readonly accessToken: string;
  /** `chat` (the default): messages and the inbox. `calls`: call control only. */
  readonly scope?: 'chat' | 'calls' | undefined;
  /** Join this conversation's room, for typing and read receipts. */
  readonly conversationId?: string | undefined;
  /** Called for every event worth forwarding. */
  readonly onEvent: (frame: RelayFrame) => void;
  /** Called once, when the upstream is gone for good. */
  readonly onClose: () => void;
}

/** Both sockets, so the caller can close them when the browser goes away. */
export interface Relay {
  close(): void;
}

/**
 * The API origin, without the `/api/v1` prefix.
 *
 * The WebSocket namespaces are mounted at the server root (`/ws/chat`), not
 * under the versioned HTTP prefix, so `apiBaseUrl()` is the wrong base here —
 * using it would produce `/api/v1/ws/chat`, which nothing serves.
 */
function socketOrigin(): string {
  return serverEnv().API_INTERNAL_URL.replace(/\/+$/u, '');
}

/**
 * Connect both namespaces and start relaying.
 *
 * `reconnection: false` on purpose: SSE has its own reconnection, driven by the
 * browser, and a socket that reconnected underneath a dead HTTP response would
 * be a connection nothing is reading. When the upstream drops, this ends the
 * stream and the browser opens a new one — which re-runs the cookie read, so a
 * session that expired in the meantime is noticed rather than papered over.
 */
export function openRelay(options: RelayOptions): Relay {
  const origin = socketOrigin();
  const auth = { token: options.accessToken };
  // `transports` is a mutable array in the driver's own type, so it is not
  // `as const`: widening it back would need a cast, and a cast here would hide
  // a real mismatch if the option ever changes shape.
  const common = { path: '/socket.io', transports: ['websocket'], auth, reconnection: false };

  let closed = false;
  const sockets: Socket[] = [];

  const shutDown = (): void => {
    if (closed) return;
    closed = true;
    for (const socket of sockets) socket.disconnect();
    options.onClose();
  };

  const chat: Socket = io(`${origin}${WS_NAMESPACES.chat}`, common);
  sockets.push(chat);

  if (options.scope === 'calls') {
    chat.on('connect', () => {
      options.onEvent({ event: RELAY_EVENTS.open, data: { conversationId: null } });
    });
    for (const event of [CALL_SERVER_EVENTS.incoming, CALL_SERVER_EVENTS.updated] as const) {
      chat.on(event, (payload: unknown) => {
        options.onEvent({ event, data: payload });
      });
    }
    chat.on('disconnect', shutDown);
    chat.on('connect_error', shutDown);
    return { close: shutDown };
  }

  const notifications: Socket = io(`${origin}${WS_NAMESPACES.notifications}`, common);
  sockets.push(notifications);

  chat.on('connect', () => {
    // The account's own room is joined by the gateway; a conversation room is
    // not, and asking for one the caller is not in is refused with the same
    // `not_found` a REST read gives. The refusal arrives as an `error` event
    // and is not forwarded: the page already knows whether it could read the
    // thread, because it server-rendered it.
    if (options.conversationId !== undefined) {
      chat.emit(CHAT_CLIENT_EVENTS.join, { conversationId: options.conversationId });
    }
    options.onEvent({
      event: RELAY_EVENTS.open,
      data: { conversationId: options.conversationId ?? null },
    });
  });

  for (const event of [
    CHAT_SERVER_EVENTS.message,
    CHAT_SERVER_EVENTS.messageUpdated,
    CHAT_SERVER_EVENTS.typing,
    CHAT_SERVER_EVENTS.read,
  ] as const) {
    chat.on(event, (payload: unknown) => {
      options.onEvent({ event, data: payload });
    });
  }

  for (const event of [
    NOTIFICATION_SERVER_EVENTS.inbox,
    NOTIFICATION_SERVER_EVENTS.unread,
  ] as const) {
    notifications.on(event, (payload: unknown) => {
      options.onEvent({ event, data: payload });
    });
  }

  // A refused or expired token disconnects the socket with no reason given.
  // Both namespaces are treated as one connection: losing either means the
  // page is no longer seeing everything it was promised.
  chat.on('disconnect', shutDown);
  notifications.on('disconnect', shutDown);
  chat.on('connect_error', shutDown);
  notifications.on('connect_error', shutDown);

  return { close: shutDown };
}
