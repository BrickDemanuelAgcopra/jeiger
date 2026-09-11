import 'server-only';

/**
 * The in-app inbox and the preference grid — `NOT-1`, feature map §32.
 *
 * ## Preferences are saved one family at a time
 *
 * `PUT /me/notification-preferences` takes **one** `NotificationPreference` and
 * answers with the whole list, "rather than the whole grid: a full-document
 * write from a stale screen would silently revert a change made on another
 * device". The screen follows that — a switch saves its own row and re-renders
 * from the answer.
 *
 * ## Some messages ignore every switch, and the screen says so
 *
 * A template the catalogue marks `transactional` is sent regardless, and only
 * the Account family is: verification, OTP, security alerts, deletion, billing.
 * A preference screen that let somebody switch those off would be making a
 * promise the engine does not keep, so the Account row renders its channel
 * toggles as what they are — inapplicable — rather than as controls that
 * quietly do nothing.
 *
 * ## Marketing is per family, and off
 *
 * `DEFAULT_PREFERENCE` is every channel on and `marketingOptIn` **false**:
 * transactional messages are what somebody asked for by using the product, and
 * marketing is what they have to opt into. Per family rather than global
 * because consent is not transferable between them — agreeing to dating tips is
 * not agreeing to business promotions.
 */

import {
  NOTIFICATION_CATEGORIES,
  type InboxItem,
  type NotificationCategory,
  type NotificationPreference,
} from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { accessToken } from '@/lib/server/session';

/** The only family whose messages ignore the toggles. */
export const TRANSACTIONAL_CATEGORY: NotificationCategory = 'account';

/** One page of the inbox, with the unread count the badge renders from. */
export interface InboxPage {
  readonly items: readonly InboxItem[];
  readonly unread: number;
  readonly nextCursor: string | null;
}

const EMPTY_INBOX: InboxPage = { items: [], unread: 0, nextCursor: null };

/**
 * `GET /me/notifications` — newest first.
 *
 * Keyset paging: `before` is the previous page's `nextCursor`. The unread count
 * comes back alongside so the badge needs no second call.
 */
export async function inbox(
  options: { readonly limit?: number; readonly before?: string } = {},
): Promise<InboxPage> {
  const token = await accessToken();
  if (token === undefined) return EMPTY_INBOX;

  const params = new URLSearchParams();
  if (options.limit !== undefined) params.set('limit', String(options.limit));
  if (options.before !== undefined) params.set('before', options.before);

  try {
    return await apiFetch<InboxPage>({
      path: `/me/notifications${params.size === 0 ? '' : `?${params.toString()}`}`,
      accessToken: token,
    });
  } catch {
    return EMPTY_INBOX;
  }
}

/**
 * `GET /me/notification-preferences` — every family, defaults included.
 *
 * The API returns a row per family whether or not one was ever saved, so the
 * grid never has to invent a default and the screen cannot disagree with the
 * engine about what happens when nobody has touched it.
 */
export async function preferences(): Promise<readonly NotificationPreference[]> {
  const token = await accessToken();
  if (token === undefined) return [];

  try {
    const response = await apiFetch<{ preferences: NotificationPreference[] }>({
      path: '/me/notification-preferences',
      accessToken: token,
    });
    return orderedByCatalogue(response.preferences);
  } catch {
    return [];
  }
}

/**
 * The families in catalogue order, not in whatever order they arrived.
 *
 * `NOTIFICATION_CATEGORIES` is the order feature map §32 lists the trigger
 * families in, and a settings grid that reordered itself between renders would
 * move a switch out from under somebody's finger.
 */
function orderedByCatalogue(
  rows: readonly NotificationPreference[],
): readonly NotificationPreference[] {
  const byCategory = new Map(rows.map((row) => [row.category, row]));
  return NOTIFICATION_CATEGORIES.flatMap((category) => {
    const row = byCategory.get(category);
    return row === undefined ? [] : [row];
  });
}
