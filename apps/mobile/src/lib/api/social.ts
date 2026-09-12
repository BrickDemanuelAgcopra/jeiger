/**
 * Friends, messaging and the notification inbox (`SOC-1`, `INB-1`, `NOT-1`).
 *
 * ## A message is a POST, and the socket is how everyone hears about it
 *
 * `CHAT_CLIENT_EVENTS` in `@jeiger/contracts` has three members — join, leave,
 * typing — and sending a message is not one of them. Its own comment says why:
 * *"a message is a `POST`, so it goes through the same validation pipe, the same
 * entitlement check, the same rate limiter and the same idempotency handling as
 * every other mutation, and the socket is how everyone hears about it. A socket
 * that could write would be a second, thinner write path to the same table."*
 *
 * So this module sends over HTTP and `src/lib/chat-socket.ts` listens. A screen
 * that posted and then waited for its own socket echo would also work, and
 * would show the sender's own message a round trip late; the composer inserts
 * the response it gets back.
 *
 * ## The inbox and the socket are two views of one thing
 *
 * `GET /me/notifications` is the durable list (a PostgreSQL row per message,
 * because a read receipt is a read-modify-write); `/ws/notifications` is the
 * live nudge that says "re-read it". The unread count comes from the inbox
 * response so the badge needs no second call.
 */

import {
  ConversationSchema,
  CreateConversationInputSchema,
  MarkReadInputSchema,
  FriendActivitySchema,
  FriendSchema,
  InboxItemSchema,
  MessageSchema,
  NotificationPreferenceSchema,
  SendMessageInputSchema,
  type Conversation,
  type CreateConversationInput,
  type Friend,
  type FriendActivity,
  type FriendshipState,
  type InboxItem,
  type Message,
  type NotificationPreference,
  type SendMessageInput,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, apiVoid, query } from './client';
import { countedListOf, cursorListOf, listOf } from './shapes';

/* ----------------------------------------------------------------- friends */

/** `GET /friends` — accepted friendships. */
export async function friends(): Promise<{ items: readonly Friend[]; total: number }> {
  return api({ path: '/friends' }, countedListOf(FriendSchema.loose()));
}

/** `GET /friends/requests` — incoming and outgoing, in one list. */
export async function friendRequests(): Promise<{ items: readonly Friend[]; total: number }> {
  return api({ path: '/friends/requests' }, countedListOf(FriendSchema.loose()));
}

/**
 * `GET /friends/activity` — `SOC-1`'s friend activity.
 *
 * `contributors` names which modules can supply activity at all. Empty means
 * the feed is empty *by construction* rather than because these friends have
 * been quiet — which is the difference between "nothing to show" and "come back
 * later", and the screen says the right one.
 */
export async function friendActivity(): Promise<{
  items: readonly FriendActivity[];
  contributors: readonly string[];
}> {
  return api(
    { path: '/friends/activity' },
    z
      .object({
        items: z.array(FriendActivitySchema.loose()),
        contributors: z.array(z.string()),
      })
      .loose(),
  );
}

/** `GET /friends/nearby` — feature map §3's nearby people. */
export async function nearbyFriends(input: {
  readonly latitude: number;
  readonly longitude: number;
  readonly radiusKm?: number;
}) {
  return api({ path: `/friends/nearby${query({ ...input })}` }, listOf(z.unknown()));
}

export async function requestFriend(userId: string): Promise<FriendshipState> {
  const { state } = await api(
    { method: 'POST', path: '/friends/requests', body: { userId } },
    z.object({ state: z.string() }).loose(),
  );
  return state as FriendshipState;
}

export async function acceptFriend(userId: string): Promise<FriendshipState> {
  const { state } = await api(
    { method: 'POST', path: `/friends/requests/${userId}/accept` },
    z.object({ state: z.string() }).loose(),
  );
  return state as FriendshipState;
}

export async function declineFriend(userId: string): Promise<FriendshipState> {
  const { state } = await api(
    { method: 'POST', path: `/friends/requests/${userId}/decline` },
    z.object({ state: z.string() }).loose(),
  );
  return state as FriendshipState;
}

export async function removeFriend(userId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `/friends/${userId}` });
}

/**
 * `POST /blocks` — `SOC-1`'s block, which applies across every surface.
 *
 * Here rather than in a "safety" module because the place a user reaches for it
 * is a conversation or a profile, and both are screens this module serves.
 */
export async function blockUser(userId: string): Promise<void> {
  await api({ method: 'POST', path: '/blocks', body: { userId } }, z.unknown());
}

export async function unblockUser(userId: string): Promise<void> {
  await apiVoid({ method: 'DELETE', path: `/blocks/${userId}` });
}

/* --------------------------------------------------------------- messaging */

/** `GET /conversations`. */
export async function conversations(): Promise<readonly Conversation[]> {
  const { items } = await api({ path: '/conversations' }, listOf(ConversationSchema.loose()));
  return items;
}

export async function conversation(conversationId: string): Promise<Conversation> {
  return api({ path: `/conversations/${conversationId}` }, ConversationSchema.loose());
}

/**
 * `GET /conversations/:id/messages` — newest first, keyset paginated.
 *
 * Cassandra-backed (`PDD §5.1`: messages are high-write time series), so there
 * is no offset and no total. A thread scrolls backwards by passing the previous
 * page's cursor, which is also why the screen renders inverted.
 */
export async function messages(
  conversationId: string,
  options: { readonly before?: string; readonly limit?: number } = {},
) {
  return api(
    { path: `/conversations/${conversationId}/messages${query({ ...options })}` },
    // The API answers `{ items }` here and the cursor comes from the last
    // item, so the wrapper is the plain list rather than the cursor one.
    listOf(MessageSchema.loose()),
  );
}

export async function createConversation(input: CreateConversationInput): Promise<Conversation> {
  const body = CreateConversationInputSchema.parse(input);
  return api(
    { method: 'POST', path: '/conversations', body },
    ConversationSchema.loose(),
  );
}

/**
 * `POST /conversations/:id/messages`.
 *
 * The response is the stored message, and the composer inserts *that* rather
 * than an optimistic copy: the server assigns the id and the timestamp, and a
 * locally invented one would be replaced a moment later — which is visible as a
 * message that jumps.
 */
export async function sendMessage(
  conversationId: string,
  input: SendMessageInput,
): Promise<Message> {
  const body = SendMessageInputSchema.parse(input);
  return api(
    { method: 'POST', path: `/conversations/${conversationId}/messages`, body },
    MessageSchema.loose(),
  );
}

/**
 * `POST /conversations/:id/read` — move the read cursor.
 *
 * `readAt` is optional and omitting it means "now". A client passes the
 * timestamp of the newest message it actually *displayed*, because a cursor
 * ahead of what was shown hides a message that arrived between the fetch and
 * the write.
 */
export async function markConversationRead(
  conversationId: string,
  readAt?: string,
): Promise<void> {
  const body = MarkReadInputSchema.parse(readAt === undefined ? {} : { readAt });
  await api({ method: 'POST', path: `/conversations/${conversationId}/read`, body }, z.unknown());
}

/* ------------------------------------------------------------------- inbox */

/** `GET /me/notifications` — the in-app channel, plus the badge count. */
export async function inbox(options: { readonly before?: string } = {}): Promise<{
  items: readonly InboxItem[];
  unread: number;
  nextCursor: string | null;
}> {
  return api(
    { path: `/me/notifications${query({ ...options })}` },
    cursorListOf(InboxItemSchema.unwrap().loose()).extend({
      unread: z.number().int().nonnegative(),
    }),
  );
}

export async function markNotificationRead(id: string): Promise<void> {
  await api({ method: 'POST', path: `/me/notifications/${id}/read` }, z.unknown());
}

export async function markAllNotificationsRead(): Promise<void> {
  await api({ method: 'POST', path: '/me/notifications/read-all' }, z.unknown());
}

/**
 * `GET /me/notification-preferences` — all six families, defaults filled in.
 *
 * The API returns every family whether or not the user has saved anything, so
 * the screen renders a complete grid and the *defaults* live in one place. A
 * client that merged its own would be a second copy that disagrees the day one
 * changes.
 */
export async function notificationPreferences(): Promise<readonly NotificationPreference[]> {
  const { preferences } = await api(
    { path: '/me/notification-preferences' },
    z.object({ preferences: z.array(NotificationPreferenceSchema.unwrap().loose()) }).loose(),
  );
  return preferences;
}

/**
 * `PUT /me/notification-preferences` — one family per call.
 *
 * Deliberately not the whole grid: a full-document write from a stale screen
 * silently reverts a change made on another device, and the screen only ever
 * changes one row at a time.
 */
export async function setNotificationPreference(
  input: NotificationPreference,
): Promise<readonly NotificationPreference[]> {
  const body = NotificationPreferenceSchema.parse(input);
  const { preferences } = await api(
    { method: 'PUT', path: '/me/notification-preferences', body },
    z.object({ preferences: z.array(NotificationPreferenceSchema.unwrap().loose()) }).loose(),
  );
  return preferences;
}
