/**
 * `/ws/chat` — the first of PDD §14's two WebSocket namespaces.
 *
 * ## What a socket may do, and what it may not
 *
 * Join a conversation, leave it, and say it is typing. That is the whole
 * client-to-server vocabulary, and **sending a message is deliberately not part
 * of it**: a message is a `POST`, so it goes through the same validation pipe,
 * the same entitlement check, the same rate limiter, the same idempotency
 * handling and the same audit path as every other mutation in this codebase.
 * A socket that could write would be a second, thinner write path to the same
 * table — and the one that skipped `@Requires`-shaped checks.
 *
 * The socket's job is delivery: `MessageService` writes, then calls
 * `messageCreated` through `CHAT_BROADCASTER`, and everyone with the thread
 * open sees it.
 *
 * ## Joining is authorized, every time
 *
 * A room name is guessable — it is a conversation id — so `conversation:join`
 * re-asks `ConversationService.requireParticipant` rather than trusting that a
 * client only asks for rooms it belongs to. The refusal is the same
 * `not_found` a REST read gives, for the same reason: "you are not in it" and
 * "it does not exist" must not be distinguishable.
 *
 * Membership is *not* re-checked on every emit. A person removed from a group
 * keeps receiving that conversation's messages until their socket reconnects,
 * which is bounded by the socket's lifetime and is the trade every room-based
 * design makes; the REST read they would do on reconnect refuses immediately.
 * A block, which is the case that matters, also stops the *sender* — the write
 * path checks it — so a blocked pair cannot reach each other through a stale
 * room.
 *
 * ## Typing is never persisted
 *
 * It is broadcast to the room and forgotten. There is no table, no log line and
 * no Cassandra row: "was typing at 03:14" is behavioural data nobody asked to
 * produce, and PDD §5.1 gives it no home.
 *
 * ## Calls (TASK-104a · `SOC-3`)
 *
 * Three more client events — `call:join`, `call:signal`, `call:leave` — carry
 * WebRTC signalling and nothing else; `CallSignallingService` holds the rules
 * (seats, relay-only, the per-socket ceiling). The call's state still changes
 * only by `POST`. `emitCall` is how `CallSocketRelay` tells both parties a
 * call moved, whichever process moved it.
 *
 * ## Authentication
 *
 * `authenticateSocket`, which calls `IdentityService.authenticate()` — the same
 * call the HTTP guard makes. An unauthenticated socket is disconnected before
 * it can join anything, and every failure looks identical.
 */

import { Injectable, Logger } from '@nestjs/common';
import {
  ConnectedSocket,
  MessageBody,
  SubscribeMessage,
  WebSocketGateway,
  WebSocketServer,
  type OnGatewayConnection,
  type OnGatewayDisconnect,
} from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import {
  CALL_CLIENT_EVENTS,
  CALL_SERVER_EVENTS,
  CHAT_CLIENT_EVENTS,
  CHAT_SERVER_EVENTS,
  ChatJoinPayloadSchema,
  ChatTypingPayloadSchema,
  WS_NAMESPACES,
  type Call,
  type Message,
  type ReadReceiptEvent,
  type TypingEvent,
  type WsError,
} from '@jeiger/contracts';

import { IdentityService } from '../../identity/identity.service.js';
import { CallSignallingService, callRoom } from '../calls/call-signalling.js';
import { ConversationRulesRegistry } from '../messaging/conversation-rules.registry.js';
import { ConversationService } from '../messaging/conversation.service.js';
import { ConversationStore } from '../messaging/conversation.store.js';
import type { ChatBroadcaster } from './chat-broadcaster.port.js';
import { authenticateSocket, conversationRoom, principalOf, userRoom } from './ws-principal.js';

@Injectable()
@WebSocketGateway({ namespace: WS_NAMESPACES.chat })
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect, ChatBroadcaster {
  private readonly logger = new Logger(ChatGateway.name);

  @WebSocketServer()
  private readonly server!: Server;

  constructor(
    private readonly identity: IdentityService,
    private readonly conversations: ConversationService,
    private readonly store: ConversationStore,
    private readonly gates: ConversationRulesRegistry,
    private readonly callSignalling: CallSignallingService,
  ) {}

  async handleConnection(client: Socket): Promise<void> {
    const principal = await authenticateSocket(client, this.identity);
    if (principal === null) return;

    /*
     * Every socket joins its own account's room on connect, so a message in a
     * conversation this client has *not* opened still reaches it — which is how
     * an unread badge moves without the client subscribing to every thread it
     * is in. The conversation rooms are the ones it opens.
     */
    await client.join(userRoom(principal.id));
  }

  @SubscribeMessage(CHAT_CLIENT_EVENTS.join)
  async join(@ConnectedSocket() client: Socket, @MessageBody() payload: unknown): Promise<void> {
    const principal = principalOf(client);
    if (principal === null) {
      client.disconnect(true);
      return;
    }

    const parsed = ChatJoinPayloadSchema.safeParse(payload);
    if (!parsed.success) {
      this.refuse(client, 'not_found', CHAT_CLIENT_EVENTS.join);
      return;
    }

    try {
      await this.conversations.requireParticipant(parsed.data.conversationId, principal.id);
    } catch {
      // Indistinguishable from a conversation that does not exist.
      this.refuse(client, 'not_found', CHAT_CLIENT_EVENTS.join);
      return;
    }

    await client.join(conversationRoom(parsed.data.conversationId));
  }

  @SubscribeMessage(CHAT_CLIENT_EVENTS.leave)
  async leave(@ConnectedSocket() client: Socket, @MessageBody() payload: unknown): Promise<void> {
    const parsed = ChatJoinPayloadSchema.safeParse(payload);
    if (!parsed.success) return;
    await client.leave(conversationRoom(parsed.data.conversationId));
  }

  /**
   * Typing, relayed to everyone else in the room.
   *
   * Only to sockets that have *joined* the conversation — `client.to(room)`
   * excludes the sender — and only if this socket is in that room, which is
   * what `rooms.has` checks. A client that never joined cannot make a room it
   * does not belong to think somebody is typing.
   */
  @SubscribeMessage(CHAT_CLIENT_EVENTS.typing)
  async handleTyping(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    const principal = principalOf(client);
    if (principal === null) {
      client.disconnect(true);
      return;
    }

    const parsed = ChatTypingPayloadSchema.safeParse(payload);
    if (!parsed.success) return;

    const room = conversationRoom(parsed.data.conversationId);
    if (!client.rooms.has(room)) {
      this.refuse(client, 'forbidden', CHAT_CLIENT_EVENTS.typing);
      return;
    }

    /*
     * P67 · `DATE-4`. A kind another module governs (`match`) is asked about
     * here too: a person who may not write — the first move is the other
     * person's, the match expired, Date Mode is off — is not shown typing
     * either, or the lock would leak through the one channel that bypasses
     * the write path. One primary-key read; the registry fails closed.
     */
    if (!(await this.mayType(parsed.data.conversationId, principal.id))) {
      this.refuse(client, 'forbidden', CHAT_CLIENT_EVENTS.typing);
      return;
    }

    const event: TypingEvent = {
      conversationId: parsed.data.conversationId,
      userId: principal.id,
      typing: parsed.data.typing,
    };
    client.to(room).emit(CHAT_SERVER_EVENTS.typing, event);
  }

  /*
   * ------------------------------------------------------------------- calls
   */

  @SubscribeMessage(CALL_CLIENT_EVENTS.join)
  async callJoin(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    const principal = principalOf(client);
    if (principal === null) {
      client.disconnect(true);
      return;
    }
    await this.callSignalling.join(this.server, client, principal, payload);
  }

  @SubscribeMessage(CALL_CLIENT_EVENTS.signal)
  async callSignal(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    const principal = principalOf(client);
    if (principal === null) {
      client.disconnect(true);
      return;
    }
    await this.callSignalling.signal(client, principal, payload);
  }

  @SubscribeMessage(CALL_CLIENT_EVENTS.leave)
  async callLeave(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: unknown,
  ): Promise<void> {
    const principal = principalOf(client);
    if (principal === null) return;
    await this.callSignalling.leave(client, principal, payload);
  }

  async handleDisconnect(client: Socket): Promise<void> {
    await this.callSignalling.disconnected(client, principalOf(client));
  }

  /**
   * A call moved. A ring reaches the callee's sockets as `call:incoming`;
   * every other move reaches both people and the call's room as
   * `call:updated` (one `emit` over every room, so a socket in two of them
   * hears it once). An ended call empties its room and frees both seats.
   */
  async emitCall(call: Call): Promise<void> {
    const people = [call.callerId, call.calleeId].filter((id): id is string => id !== null);
    if (call.status === 'ringing') {
      if (call.calleeId !== null) {
        this.server.to(userRoom(call.calleeId)).emit(CALL_SERVER_EVENTS.incoming, call);
      }
      if (call.callerId !== null) {
        this.server.to(userRoom(call.callerId)).emit(CALL_SERVER_EVENTS.updated, call);
      }
      return;
    }
    this.server
      .to([...people.map(userRoom), callRoom(call.id)])
      .emit(CALL_SERVER_EVENTS.updated, call);
    if (call.status === 'ended') {
      await this.callSignalling.releaseSeats(this.server, call.id, [call.callerId, call.calleeId]);
    }
  }

  /*
   * ------------------------------------------------- the `ChatBroadcaster` half
   */

  /**
   * A new message, to the conversation's room **and** to each participant's own
   * room.
   *
   * Both, because they answer different needs: the conversation room reaches
   * the clients with the thread open, and the per-account room reaches the ones
   * that do not have it open but whose unread badge has to move. Socket.IO
   * deduplicates by socket, so a client in both rooms receives one copy.
   */
  async messageCreated(conversationId: string, message: Message): Promise<void> {
    const rooms = [conversationRoom(conversationId)];
    try {
      const participants = await this.conversations.activeParticipants(conversationId);
      rooms.push(...participants.map((row) => userRoom(row.userId)));
    } catch (error) {
      // The conversation room still gets it, which is the client with the
      // thread open — the one that would notice.
      this.logger.warn(
        `Could not resolve the participants of ${conversationId} for delivery: ` +
          (error instanceof Error ? error.message : String(error)),
      );
    }

    /*
     * **One** `emit` over every room, not one per room. Socket.IO deduplicates
     * across the rooms of a single `to()` call and not across separate calls,
     * so two emits would deliver the same message twice to a client that has
     * the thread open — which is exactly the common case.
     */
    this.server.to(rooms).emit(CHAT_SERVER_EVENTS.message, message);
  }

  async messageUpdated(conversationId: string, message: Message): Promise<void> {
    this.server
      .to(conversationRoom(conversationId))
      .emit(CHAT_SERVER_EVENTS.messageUpdated, message);
  }

  async readReceipt(receipt: ReadReceiptEvent): Promise<void> {
    this.server.to(conversationRoom(receipt.conversationId)).emit(CHAT_SERVER_EVENTS.read, receipt);
  }

  /**
   * Typing, published from the server side.
   *
   * The socket handler above is `handleTyping`, not this — the method name of a
   * `@SubscribeMessage` handler is free, and giving the two different names is
   * what lets one class be both the gateway and the `ChatBroadcaster` the
   * services depend on.
   */
  async typing(event: TypingEvent): Promise<void> {
    this.server.to(conversationRoom(event.conversationId)).emit(CHAT_SERVER_EVENTS.typing, event);
  }

  /** The typing half of P67's gate: an ungated kind is always yes; a gated one asks its owner. */
  private async mayType(conversationId: string, userId: string): Promise<boolean> {
    let conversation;
    try {
      conversation = await this.store.find(conversationId);
    } catch (error) {
      this.logger.warn(
        `Could not read ${conversationId} for a typing event; refusing: ` +
          (error instanceof Error ? error.message : String(error)),
      );
      return false;
    }
    if (conversation === null) return false;
    if (!this.gates.isGated(conversation.kind)) return true;
    return (await this.gates.maySend(conversation, userId)).allowed;
  }

  private refuse(client: Socket, code: WsError['code'], event: string): void {
    const error: WsError = { code, event };
    client.emit(CHAT_SERVER_EVENTS.error, error);
  }
}
