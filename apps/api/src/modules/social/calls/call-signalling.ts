/**
 * Call signalling on `/ws/chat` (`SOC-3`; TASK-104a · ADR-155).
 *
 * WebRTC needs the two devices to swap an offer, an answer and their ICE
 * candidates before media can flow. JEIGER relays those and nothing else: no
 * signal is stored, logged or inspected beyond its shape and the relay-only
 * rule, and none changes a call's state — answering and hanging up are
 * `POST`s (`CallsController`), the `ChatGateway` rule that a socket has no
 * write path.
 *
 * ## A seat per party
 *
 * `call:join` puts one socket of each party in the call's room. The callee's
 * phone and laptop both ring; the one that answered joins, and the other is
 * refused — otherwise two devices would answer one offer. The seat is a Redis
 * key holding the socket id (`SET NX`, with a TTL past the call's cap), so it
 * holds across `api-core` replicas. A seat whose socket is gone — a crashed
 * pod, a dropped network — is taken over by the next join from that person,
 * which is what lets a reconnecting device back in.
 *
 * ## What is relayed, and when
 *
 * Only from a socket that holds a seat in the room, only while the call is
 * `active`, only in `CallSignalSchema`'s shape and size, and only after
 * `sanitizeCallSignal` has removed every candidate that names the sender's
 * own address when `calls.relay_only` holds. A socket that floods the room is
 * cut off at {@link CALL_SIGNALS_PER_SOCKET}.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  CALL_CLIENT_EVENTS,
  CALL_SERVER_EVENTS,
  CHAT_SERVER_EVENTS,
  CallJoinPayloadSchema,
  CallSignalPayloadSchema,
  sanitizeCallSignal,
  type CallPeerLeftEvent,
  type CallSignalEvent,
  type WsError,
} from '@jeiger/contracts';
import type { Server, Socket } from 'socket.io';

import { InjectRedis } from '../../../infra/redis/redis.decorators.js';
import type { RedisKeyValue } from '../../../infra/redis/redis.types.js';
import { ConfigStore } from '../../config/config-store.service.js';
import type { Principal } from '../../identity/identity.types.js';
import { CallService } from './call.service.js';

/** Signals one socket may relay in one call: an offer, an answer and a few dozen candidates is normal. */
export const CALL_SIGNALS_PER_SOCKET = 500;

/** Where a socket keeps the seats it holds, so a disconnect can give them back. */
const SOCKET_SEATS = 'callSeats';
const SOCKET_SIGNAL_COUNTS = 'callSignalCounts';

/** The room a call's two seated sockets share. */
export function callRoom(callId: string): string {
  return `call:${callId}`;
}

export function callSeatKey(callId: string, userId: string): string {
  return `social:call:seat:${callId}:${userId}`;
}

@Injectable()
export class CallSignallingService {
  private readonly logger = new Logger(CallSignallingService.name);

  constructor(
    private readonly calls: CallService,
    private readonly config: ConfigStore,
    @InjectRedis('cache') private readonly redis: RedisKeyValue,
  ) {}

  async join(
    server: Server,
    client: Socket,
    principal: Principal,
    payload: unknown,
  ): Promise<void> {
    const parsed = CallJoinPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      refuse(client, 'not_found', CALL_CLIENT_EVENTS.join);
      return;
    }
    const { callId } = parsed.data;

    let seat;
    try {
      seat = await this.calls.seatOf(callId, principal.id);
    } catch (error) {
      this.logger.warn(
        `could not read call ${callId} for a join; refusing: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      refuse(client, 'not_found', CALL_CLIENT_EVENTS.join);
      return;
    }
    // "Not yours" and "no such call" are one answer, as on the REST side.
    if (seat === null) {
      refuse(client, 'not_found', CALL_CLIENT_EVENTS.join);
      return;
    }
    const { call, role } = seat;
    const joinable = call.status === 'active' || (call.status === 'ringing' && role === 'caller');
    if (!joinable) {
      refuse(client, 'forbidden', CALL_CLIENT_EVENTS.join);
      return;
    }

    if (!(await this.claimSeat(server, client, callId, principal.id))) {
      refuse(client, 'forbidden', CALL_CLIENT_EVENTS.join);
      return;
    }
    seatsOf(client).add(callId);
    await client.join(callRoom(callId));
  }

  async signal(client: Socket, principal: Principal, payload: unknown): Promise<void> {
    const parsed = CallSignalPayloadSchema.safeParse(payload);
    if (!parsed.success) return;
    const { callId, signal } = parsed.data;

    const room = callRoom(callId);
    if (!client.rooms.has(room)) {
      refuse(client, 'forbidden', CALL_CLIENT_EVENTS.signal);
      return;
    }

    const counts = signalCountsOf(client);
    const sent = (counts.get(callId) ?? 0) + 1;
    counts.set(callId, sent);
    if (sent > CALL_SIGNALS_PER_SOCKET) {
      refuse(client, 'rate_limited', CALL_CLIENT_EVENTS.signal);
      return;
    }

    let seat;
    try {
      seat = await this.calls.seatOf(callId, principal.id);
    } catch {
      refuse(client, 'forbidden', CALL_CLIENT_EVENTS.signal);
      return;
    }
    // Nothing is relayed before the callee answers, or after anybody hangs up.
    if (seat === null || seat.call.status !== 'active') {
      refuse(client, 'forbidden', CALL_CLIENT_EVENTS.signal);
      return;
    }

    const relayOnly = await this.config.get('calls.relay_only', {});
    const clean = sanitizeCallSignal(signal, relayOnly);
    if (clean === null) return;

    const event: CallSignalEvent = { callId, fromUserId: principal.id, signal: clean };
    client.to(room).emit(CALL_SERVER_EVENTS.signal, event);
  }

  async leave(client: Socket, principal: Principal, payload: unknown): Promise<void> {
    const parsed = CallJoinPayloadSchema.safeParse(payload);
    if (!parsed.success) return;
    await this.vacate(client, principal.id, parsed.data.callId);
  }

  /** A socket went away: give back every seat it held and tell the other party. */
  async disconnected(client: Socket, principal: Principal | null): Promise<void> {
    if (principal === null) return;
    // A copy: `vacate` deletes from the set being walked.
    for (const callId of Array.from(seatsOf(client))) {
      // eslint-disable-next-line no-await-in-loop -- a socket holds one seat, rarely two
      await this.vacate(client, principal.id, callId);
    }
  }

  /** The call ended: nobody holds a seat in it any more. */
  async releaseSeats(
    server: Server,
    callId: string,
    userIds: readonly (string | null)[],
  ): Promise<void> {
    await Promise.all(
      userIds
        .filter((id): id is string => id !== null)
        .map(async (id) => this.redis.del(callSeatKey(callId, id)).catch(() => 0)),
    );
    server.in(callRoom(callId)).socketsLeave(callRoom(callId));
  }

  /* ------------------------------------------------------------ internal */

  private async claimSeat(
    server: Server,
    client: Socket,
    callId: string,
    userId: string,
  ): Promise<boolean> {
    const key = callSeatKey(callId, userId);
    const ttl = await this.seatTtlSeconds();
    try {
      if ((await this.redis.set(key, client.id, 'EX', ttl, 'NX')) === 'OK') return true;
      const holder = await this.redis.get(key);
      if (holder === client.id) return true;
      if (holder !== null) {
        // Another device of the same person — unless that socket is gone.
        const alive = await server.in(holder).fetchSockets();
        if (alive.length > 0) return false;
      }
      await this.redis.set(key, client.id, 'EX', ttl);
      return true;
    } catch (error) {
      this.logger.warn(
        `could not claim a seat in call ${callId}; refusing: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
  }

  private async vacate(client: Socket, userId: string, callId: string): Promise<void> {
    /*
     * The seat set is the record, not `client.rooms`: by the time Socket.IO
     * reports a disconnect it has already taken the socket out of every room.
     */
    const wasSeated = seatsOf(client).delete(callId);
    signalCountsOf(client).delete(callId);
    const room = callRoom(callId);
    await client.leave(room);
    try {
      const key = callSeatKey(callId, userId);
      if ((await this.redis.get(key)) === client.id) await this.redis.del(key);
    } catch (error) {
      // The TTL frees it; the next join from this person also takes over a dead seat.
      this.logger.warn(
        `could not release a seat in call ${callId}: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }
    if (wasSeated) {
      const event: CallPeerLeftEvent = { callId, userId };
      // Through the namespace: a disconnected socket can no longer speak into a room.
      client.nsp.to(room).except(client.id).emit(CALL_SERVER_EVENTS.peerLeft, event);
    }
  }

  private async seatTtlSeconds(): Promise<number> {
    const limits = await this.config.get('calls.limits', {});
    return limits.ringTimeoutSeconds + limits.maxDurationMinutes * 60 + 60;
  }
}

function seatsOf(client: Socket): Set<string> {
  const existing = client.data[SOCKET_SEATS] as Set<string> | undefined;
  if (existing instanceof Set) return existing;
  const created = new Set<string>();
  client.data[SOCKET_SEATS] = created;
  return created;
}

function signalCountsOf(client: Socket): Map<string, number> {
  const existing = client.data[SOCKET_SIGNAL_COUNTS] as Map<string, number> | undefined;
  if (existing instanceof Map) return existing;
  const created = new Map<string, number>();
  client.data[SOCKET_SIGNAL_COUNTS] = created;
  return created;
}

function refuse(client: Socket, code: WsError['code'], event: string): void {
  const error: WsError = { code, event };
  client.emit(CHAT_SERVER_EVENTS.error, error);
}
