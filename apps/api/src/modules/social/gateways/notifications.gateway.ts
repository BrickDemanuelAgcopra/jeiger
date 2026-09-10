/**
 * `/ws/notifications` — the second of PDD §14's two namespaces.
 *
 * ## Why it is a second namespace rather than a second event on the first
 *
 * PDD §14 names two, and the reason holds up: a client with a conversation open
 * wants that thread's messages and not the whole notification firehose, and a
 * client that only wants its inbox badge to move does not want every message of
 * every conversation it is in. Two namespaces means a client subscribes to what
 * it can render, and a mobile client in the background can hold the cheap one.
 *
 * ## It is delivery, not notification
 *
 * P09's `notification` module decides *what* a notification is — the template,
 * the preferences, the suppression list, the `inbox_items` row. This gateway
 * pushes one that already exists to a connected client, so it knows nothing
 * about templates and takes an already-rendered payload.
 *
 * Nothing calls it in P24. `NOTIFICATION_BROADCASTER` is bound and the room is
 * joined, so the seam is real and testable; the notification module starts
 * using it when P30's inbox screen needs a live badge. The socket is useful
 * from day one regardless, because `ChatGateway` already pushes new messages to
 * a per-account room — which is the badge the consumer surface actually shows.
 *
 * Authentication is `authenticateSocket`, the same call the HTTP guard makes,
 * and every failure is the same disconnect.
 */

import { Injectable } from '@nestjs/common';
import { WebSocketGateway, WebSocketServer, type OnGatewayConnection } from '@nestjs/websockets';
import type { Server, Socket } from 'socket.io';
import { NOTIFICATION_SERVER_EVENTS, WS_NAMESPACES } from '@jeiger/contracts';

import { IdentityService } from '../../identity/identity.service.js';
import type { NotificationBroadcaster } from './notification-broadcaster.port.js';
import { authenticateSocket, userRoom } from './ws-principal.js';

@Injectable()
@WebSocketGateway({ namespace: WS_NAMESPACES.notifications })
export class NotificationsGateway implements OnGatewayConnection, NotificationBroadcaster {
  @WebSocketServer()
  private readonly server!: Server;

  constructor(private readonly identity: IdentityService) {}

  async handleConnection(client: Socket): Promise<void> {
    const principal = await authenticateSocket(client, this.identity);
    if (principal === null) return;

    /*
     * One room per account, and no other room on this namespace. There is
     * nothing here a client subscribes *to*: everything on this socket is
     * addressed to the person holding it, so a `join` verb would only be a way
     * to ask for somebody else's.
     */
    await client.join(userRoom(principal.id));
  }

  async inboxItem(userId: string, item: Readonly<Record<string, unknown>>): Promise<void> {
    this.server.to(userRoom(userId)).emit(NOTIFICATION_SERVER_EVENTS.inbox, item);
  }

  async unread(userId: string, count: number): Promise<void> {
    this.server.to(userRoom(userId)).emit(NOTIFICATION_SERVER_EVENTS.unread, { count });
  }
}
