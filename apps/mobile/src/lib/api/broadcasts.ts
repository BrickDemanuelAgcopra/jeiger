/**
 * A broadcast somebody was sent (`NOT-1`, `SOC-4`; P88g over P88a's
 * `GET /me/broadcasts/:id`).
 *
 * The phone only **receives** broadcasts: the composers are the organizer's web
 * console and the group dashboard (P88d), and §32 names no phone composer. What
 * reaches the phone is a push whose `deepLink` is
 * `BROADCAST_DEEP_LINK_TEMPLATE` (`/broadcasts/{{broadcastId}}`) — the same
 * path the web route answers — so Expo Router lands it on
 * `app/broadcasts/[broadcastId].tsx` with no mapping of its own.
 *
 * ## A 404 is "not yours", and says neither half
 *
 * The API answers the same 404 for a broadcast that does not exist and one
 * that was not sent to this account, so this cannot tell them apart and
 * returns `null` for both. A 401 is thrown: the screen tells a signed-out
 * reader to sign in, which a missing broadcast would not.
 *
 * Reading it is what the campaign's `opened` figure counts; the screen reads it
 * once per visit and nothing here caches it.
 */

import { ReceivedBroadcastSchema, type ReceivedBroadcast } from '@jeiger/contracts';

import { ApiError, api } from './client';

export async function receivedBroadcast(broadcastId: string): Promise<ReceivedBroadcast | null> {
  try {
    return await api(
      { path: `/me/broadcasts/${encodeURIComponent(broadcastId)}` },
      ReceivedBroadcastSchema,
    );
  } catch (caught) {
    if (caught instanceof ApiError && (caught.status === 404 || caught.status === 400)) {
      return null;
    }
    throw caught;
  }
}
