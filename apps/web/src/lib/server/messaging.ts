import 'server-only';

/**
 * Conversations and messages — `SOC-1`, feature map §19.
 *
 * ## A conversation names its participants by id and nothing else
 *
 * `ConversationParticipantState` is `{ userId, role, lastReadAt, archivedAt,
 * mutedUntil, leftAt }`. There is no display name and no avatar anywhere on the
 * wire, so rendering a conversation list means resolving each participant
 * through `GET /profiles/:userId` — one request per person, because there is no
 * batch profile read. `participantProfiles` de-duplicates across the whole list
 * first (a list of twenty threads with the same handful of people is a handful
 * of requests, not twenty) and runs them concurrently. Recorded in PRD §12
 * beside P29's batch-media gap, because the fix is the same shape.
 *
 * ## Sending is a POST, and that is deliberate
 *
 * The chat socket's client-to-server vocabulary is join, leave and typing —
 * sending is not in it, so that a message goes through the same validation, the
 * same entitlement check, the same rate limiter and the same idempotency
 * handling as every other mutation. This module reads; `actions/messaging.actions.ts`
 * writes; and `lib/server/chat-relay.ts` is how the page hears about it.
 */

import type { Conversation, Message, ProfilePreview } from '@jeiger/contracts';

import { forwardedFromHeaders } from '@/lib/server/bff';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { accessToken } from '@/lib/server/session';

/** One page of the conversation list, newest activity first. */
export async function conversations(
  options: {
    readonly limit?: number;
    readonly before?: string;
    readonly includeArchived?: boolean;
  } = {},
): Promise<readonly Conversation[]> {
  const token = await accessToken();
  if (token === undefined) return [];

  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.before !== undefined) params.set('before', options.before);
  if (options.includeArchived === true) params.set('includeArchived', 'true');

  try {
    const response = await apiFetch<{ items: Conversation[] }>({
      forward: await forwardedFromHeaders(),
      path: `/conversations${params.size === 0 ? '' : `?${params.toString()}`}`,
      accessToken: token,
    });
    return response.items;
  } catch {
    return [];
  }
}

/**
 * One conversation's header, or `null`.
 *
 * "Not yours" and "does not exist" are the same 404 by design, so this cannot
 * tell them apart either — which is correct: a page that said "you are not in
 * this conversation" would confirm the conversation exists.
 */
export async function conversation(conversationId: string): Promise<Conversation | null> {
  const token = await accessToken();
  if (token === undefined) return null;

  try {
    return await apiFetch<Conversation>({
      forward: await forwardedFromHeaders(),
      path: `/conversations/${encodeURIComponent(conversationId)}`,
      accessToken: token,
    });
  } catch (error) {
    if (error instanceof ApiError && [400, 403, 404].includes(error.status)) return null;
    throw error;
  }
}

/**
 * A page of a thread, **newest first** — which is how the API answers and is
 * not how a thread reads.
 *
 * Reversed here rather than in the component, so every caller gets the same
 * order and nobody has to remember. Paging backwards through `before` prepends
 * older messages, which is what "load earlier" means.
 */
export async function messages(
  conversationId: string,
  options: { readonly limit?: number; readonly before?: string } = {},
): Promise<readonly Message[]> {
  const token = await accessToken();
  if (token === undefined) return [];

  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.before !== undefined) params.set('before', options.before);

  try {
    const response = await apiFetch<{ items: Message[] }>({
      forward: await forwardedFromHeaders(),
      path: `/conversations/${encodeURIComponent(conversationId)}/messages${
        params.size === 0 ? '' : `?${params.toString()}`
      }`,
      accessToken: token,
    });
    return response.items.toReversed();
  } catch {
    return [];
  }
}

/**
 * Every participant of every conversation, resolved once.
 *
 * The caller's own id is excluded: a thread does not need to look up the person
 * reading it, and `viewer` already names them.
 */
export async function participantProfiles(
  conversationList: readonly Conversation[],
  viewerId: string | undefined,
): Promise<Map<string, ProfilePreview>> {
  const ids = [
    ...new Set(
      conversationList.flatMap((entry) =>
        entry.participants.map((participant) => participant.userId),
      ),
    ),
  ].filter((id) => id !== viewerId);

  return profilesById(ids);
}

/** Several profiles, keyed by user id. Failures are omitted, never thrown. */
export async function profilesById(
  userIds: readonly string[],
): Promise<Map<string, ProfilePreview>> {
  const token = await accessToken();
  if (token === undefined) return new Map();

  const resolved = await Promise.all(
    userIds.map(async (userId) => {
      try {
        return await apiFetch<ProfilePreview>({
          forward: await forwardedFromHeaders(),
          path: `/profiles/${encodeURIComponent(userId)}`,
          accessToken: token,
        });
      } catch {
        // A blocked, deleted or privacy-restricted account. The row renders
        // with the fallback name rather than disappearing, because a thread
        // that silently lost a participant reads as data loss.
        return null;
      }
    }),
  );

  const byId = new Map<string, ProfilePreview>();
  for (const entry of resolved) {
    if (entry !== null) byId.set(entry.userId, entry);
  }
  return byId;
}
