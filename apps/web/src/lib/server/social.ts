import 'server-only';

/**
 * Friends, followers, blocks and nearby — `SOC-1`, feature map §19.
 *
 * ## The whole surface is behind one flag
 *
 * `FriendsController` calls `assertEnabled` on every route, including
 * `/friends/nearby`, so `friends_enabled` governs §19's first row entire. It
 * ships **off**, like every flag. Every read here answers the empty list when
 * the flag refuses, and `friendsEnabled()` is what lets a page say "not
 * available" rather than showing an empty friends list to somebody who has
 * friends.
 *
 * ## Rows carry ids, not people
 *
 * `Friend` is `{ userId, state, requestedBy, requestedAt, respondedAt }`. Who
 * that is comes from `profilesById` in `lib/server/messaging.ts` — the same
 * per-user resolution the conversation list needs, so it lives in one place.
 *
 * ## `requestedBy` is what decides which buttons render
 *
 * A pending friendship shows "accept / decline" to the person who did **not**
 * open it and "cancel" to the one who did. Both are the same row in the same
 * state; the only thing that tells them apart is `requestedBy`, which is why it
 * is on the wire.
 */

import type { Block, Follow, Friend, FriendActivity, ProfilePreview } from '@jeiger/contracts';

import { forwardedFromHeaders } from '@/lib/server/bff';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { profilesById } from '@/lib/server/messaging';
import { accessToken } from '@/lib/server/session';

/**
 * `GET /friends/nearby` — a user id and a distance, and nothing else.
 *
 * Not a `ProfilePreview`: the route answers who is near, and who *they are* is
 * a second question with its own privacy rules, answered by `GET /profiles/:id`
 * like every other name on these pages.
 */
export interface NearbyPerson {
  readonly userId: string;
  readonly distanceKm: number;
}

/** What a refusal looks like, told apart from "you have none". */
export type SocialList<T> =
  { readonly kind: 'ok'; readonly items: readonly T[] } | { readonly kind: 'unavailable' };

async function list<T>(path: string, key = 'items'): Promise<SocialList<T>> {
  const token = await accessToken();
  if (token === undefined) return { kind: 'unavailable' };

  try {
    const response = await apiFetch<Record<string, T[]>>({
      forward: await forwardedFromHeaders(),
      path,
      accessToken: token,
    });
    return { kind: 'ok', items: response[key] ?? [] };
  } catch (error) {
    // 403 is the flag saying no — `assertEnabled` produces the same shape a
    // `can()` denial does. Anything else is treated the same way here: a
    // friends page that threw would be a worse answer than one that says the
    // feature is not available.
    if (error instanceof ApiError) return { kind: 'unavailable' };
    throw error;
  }
}

/** Accepted friendships. */
export function friends(): Promise<SocialList<Friend>> {
  return list<Friend>('/friends');
}

/** Pending requests in both directions — `requestedBy` says which. */
export function friendRequests(): Promise<SocialList<Friend>> {
  return list<Friend>('/friends/requests');
}

/** What friends have been doing (§19 row 1). Contributed by `event` in P43. */
export function friendActivity(): Promise<SocialList<FriendActivity>> {
  return list<FriendActivity>('/friends/activity');
}

/**
 * People whose home city is near this one's.
 *
 * The radius and the result cap are `social.nearby_radius_km` and
 * `social.nearby_result_limit`, resolved by the API — this app states neither,
 * and passes a radius only when somebody moved the control.
 */
export function nearby(radiusKm?: number): Promise<SocialList<NearbyPerson>> {
  const suffix = radiusKm === undefined ? '' : `?radiusKm=${String(radiusKm)}`;
  return list<NearbyPerson>(`/friends/nearby${suffix}`);
}

/** Who and what this account follows. */
export function follows(): Promise<SocialList<Follow>> {
  return list<Follow>('/follows');
}

/** Accounts this one has blocked. Never a flag question — blocking is not optional. */
export function blocks(): Promise<SocialList<Block>> {
  return list<Block>('/blocks');
}

/**
 * Whether §19's friends surface is switched on at all.
 *
 * Derived from a real call rather than from `/flags/evaluate`, because
 * `assertEnabled` is what actually decides and a second source could disagree
 * with it. One request, and the page needs the list anyway.
 */
export function friendsEnabled(result: SocialList<unknown>): boolean {
  return result.kind === 'ok';
}

/**
 * Everyone named by a set of rows, resolved once.
 *
 * The rows name their person differently — a friendship has `userId`, a block
 * has `blockedUserId` — so the caller says which, rather than this guessing
 * from whichever key happens to be present.
 */
export async function peopleIn(userIds: readonly string[]): Promise<Map<string, ProfilePreview>> {
  return profilesById([...new Set(userIds)]);
}
