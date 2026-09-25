/**
 * The organizer's Event Boost, as the phone reads it (`EVT-10`; P87f, over
 * P87a's API and beside P87e's web twin; ADR-106, ADR-110).
 *
 * ## Two reads, and only one of them needs a session
 *
 * `GET /ads/packages` is `@Public()` and answers the promotion catalogue
 * **priced for the caller's country**, which the API resolves from the edge
 * headers of the request that reaches it. `GET /me/ads/promotions` is the
 * buyer's own list and is never gated — a switch turned off must stop new
 * purchases rather than hide what somebody already paid for.
 *
 * ## Why `Read<T>` rather than `T | null`
 *
 * Boosting has the third answer. The `event_boost` flag sits on top of `ads`
 * and **both ship off**, and the API answers a 404 `boost_unavailable` when
 * either is — deliberately, so an operator's switch does not advertise the
 * feature it has switched off. A screen still has to say something, so the
 * refusal is kept rather than flattened into "no packages".
 *
 * ## Nothing here prices anything, and nothing here filters an event's boosts
 *
 * `packagePriceFor` is the contracts' resolver and the API has already applied
 * it — a package arrives carrying the single price this caller pays.
 * `boostsForEvent` is the contracts' filter, applied by the screen. A second
 * arithmetic or a second predicate on this side could only ever disagree with
 * the one that charges and the one that counts.
 */

import {
  AdCampaignListSchema,
  AdCampaignSchema,
  AdPackageListSchema,
  type AdCampaign,
  type AdPackage,
} from '@jeiger/contracts';

import { ApiError, api } from './client';
import type { Read, Refused } from './refusal';

export { isRefused, type Read, type Refused } from './refusal';

/**
 * The one place a status becomes an answer.
 *
 * A **404 carrying a reason** is kept as a refusal rather than turned into
 * `null`: `boost_unavailable` is a 404 on purpose, and a screen that read it
 * as "there are no packages" would tell an organizer the catalogue is empty
 * when the feature is simply off here. A bare 404 — no reason — stays `null`,
 * which is this app's "missing section".
 */
function answerOf<T>(caught: unknown): Read<T> {
  if (!(caught instanceof ApiError)) throw caught;
  if (caught.status === 404) return caught.denyReason === undefined ? null : refusedBy(caught);
  if (caught.status === 400) return null;
  if ([403, 409, 503].includes(caught.status)) return refusedBy(caught);
  throw caught;
}

function refusedBy(caught: ApiError): Refused {
  return {
    refused: true,
    status: caught.status,
    reason: caught.denyReason,
    message: caught.message,
  };
}

/** The promotion catalogue, priced for wherever this request came from. */
export async function promotionPackages(): Promise<Read<readonly AdPackage[]>> {
  try {
    return (await api({ path: '/ads/packages' }, AdPackageListSchema)).items;
  } catch (caught) {
    return answerOf<readonly AdPackage[]>(caught);
  }
}

/** Every boost this account has bought, newest first. Never gated. */
export async function myBoosts(): Promise<Read<readonly AdCampaign[]>> {
  try {
    return (await api({ path: '/me/ads/promotions' }, AdCampaignListSchema)).items;
  } catch (caught) {
    return answerOf<readonly AdCampaign[]>(caught);
  }
}

/**
 * Stop a boost. Throws on a refusal, so the screen words it with `refusalOf`.
 *
 * Never gated, for the reason the list is not: turning the capability off must
 * not strand money somebody already spent.
 */
export async function cancelBoost(campaignId: string): Promise<AdCampaign> {
  return api(
    { method: 'POST', path: `/me/ads/promotions/${encodeURIComponent(campaignId)}/cancel` },
    AdCampaignSchema,
  );
}
