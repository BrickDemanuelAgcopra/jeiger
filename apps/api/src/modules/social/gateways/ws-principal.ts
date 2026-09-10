/**
 * Who is on the other end of a socket (PDD §14).
 *
 * **The same call the HTTP guard makes.** `jwt-auth.guard.ts`'s header wrote
 * this file's contract a prompt in advance: *"the work — signature, revocation
 * marker, account state — is `IdentityService.authenticate()`, so the guard is
 * a thin adapter between HTTP and a service that a worker or a WebSocket
 * gateway (P24) can call the same way."* There is no second token verifier, no
 * second revocation check and no second idea of what a `Principal` is.
 *
 * ## Where the token comes from, and in what order
 *
 * 1. `handshake.auth.token` — the Socket.IO client's own field, and the one a
 *    browser can set. It is the primary because a browser's WebSocket API
 *    cannot set an `Authorization` header, so a header-only contract would be
 *    unusable from the web app.
 * 2. The `Authorization: Bearer` header — for a native client and for tests.
 *
 * **Never a query parameter.** A token in a URL ends up in an access log, in a
 * proxy's log, and in a `Referer`; the whole point of a short-lived access
 * token is spoiled by writing it somewhere durable.
 *
 * ## Every failure is the same disconnect
 *
 * Bad signature, expired, revoked session, suspended account, no token at all —
 * one outcome, told apart in the log and nowhere else. That is the posture
 * `JwtAuthGuard` takes for the same reason: distinguishing them hands an
 * attacker a progress indicator, where "expired" means the forgery was
 * structurally valid and "revoked" confirms the session id was real.
 *
 * The socket is disconnected **before** it can join anything. A connection that
 * is allowed to linger unauthenticated is a connection that can be raced into
 * a room.
 */

import { Logger } from '@nestjs/common';

import type { IdentityService } from '../../identity/identity.service.js';
import type { Principal } from '../../identity/identity.types.js';

/** The slice of a Socket.IO socket this reads. Structural, so a test needs no server. */
export interface AuthenticatableSocket {
  readonly id: string;
  readonly handshake: {
    auth?: Record<string, unknown> | undefined;
    headers?: Record<string, string | string[] | undefined> | undefined;
  };
  readonly data: Record<string, unknown>;
  disconnect(close?: boolean): unknown;
}

/** Where the authenticated principal is kept for the life of the socket. */
export const SOCKET_PRINCIPAL = 'principal';

const logger = new Logger('WsPrincipal');

/**
 * Authenticate a socket, attach the principal, or disconnect it.
 *
 * @returns the principal, or `null` when the socket has already been
 * disconnected. A caller that gets `null` must return immediately — the socket
 * is gone.
 */
export async function authenticateSocket(
  socket: AuthenticatableSocket,
  identity: IdentityService,
): Promise<Principal | null> {
  const token = tokenFrom(socket);
  if (token === undefined) {
    logger.debug(`socket ${socket.id} presented no token`);
    socket.disconnect(true);
    return null;
  }

  try {
    const principal = await identity.authenticate(token);
    socket.data[SOCKET_PRINCIPAL] = principal;
    return principal;
  } catch (error) {
    // The reason is logged and never sent. See the header.
    logger.debug(
      `socket ${socket.id} failed authentication: ` +
        (error instanceof Error ? error.message : String(error)),
    );
    socket.disconnect(true);
    return null;
  }
}

/** The principal already attached to a socket, if it has one. */
export function principalOf(socket: AuthenticatableSocket): Principal | null {
  const principal = socket.data[SOCKET_PRINCIPAL];
  return isPrincipal(principal) ? principal : null;
}

function isPrincipal(value: unknown): value is Principal {
  return typeof value === 'object' && value !== null && 'id' in value && 'sessionId' in value;
}

/** Read the bearer token from the handshake, in the order the header sets out. */
export function tokenFrom(socket: AuthenticatableSocket): string | undefined {
  const fromAuth = socket.handshake.auth?.['token'];
  if (typeof fromAuth === 'string' && fromAuth.trim().length > 0) return fromAuth.trim();

  const header = socket.handshake.headers?.['authorization'];
  const value = Array.isArray(header) ? header[0] : header;
  if (typeof value !== 'string') return undefined;

  const [scheme, ...rest] = value.split(' ');
  if (scheme?.toLowerCase() !== 'bearer') return undefined;

  const token = rest.join(' ').trim();
  return token.length === 0 ? undefined : token;
}

/** The room every socket of one account joins — `/ws/notifications`, and DM fan-out. */
export function userRoom(userId: string): string {
  return `user:${userId}`;
}

/** The room a conversation's participants join on `/ws/chat`. */
export function conversationRoom(conversationId: string): string {
  return `conversation:${conversationId}`;
}
