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
  AdClickResponseSchema,
  AdCounterCodeSchema,
  AdImpressionIdSchema,
  AdPackageListSchema,
  AdServeResponseSchema,
  EMPTY_AD_SLOT,
  type AdCampaign,
  type AdCounterCode,
  type AdPackage,
  type AdPlacement,
  type AdServeResponse,
} from '@jeiger/contracts';

import { clientPlatform } from '../platform';
import { ApiError, api, query } from './client';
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

/** What a screen tells the ad server about itself (P79's targeting facts). */
export interface AdSlotFacts {
  readonly placement: AdPlacement;
  /** The screen's own subject, never advertised on itself. */
  readonly pageSubjectId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly locationId?: string | undefined;
  readonly count?: number | undefined;
}

/**
 * `GET /ads/serve` for one placement (TASK-094h · `ADS-1`, `ADS-2`; the web's
 * `adSlot`, P94a).
 *
 * **Every failure is an empty slot**, never an error: an advertisement is the
 * one section of a screen nobody came for, so an ads outage, a flag switched
 * off or a shape this app does not recognise costs the screen nothing.
 *
 * With the session when there is one (`adFree` and the "remove ads" prompt are
 * answers about the viewer's plan), and the platform named twice — the
 * route's own `platform` parameter and the header — because a campaign may be
 * targeted at `ios` or `android` and a request that names none matches none
 * (q505).
 */
export async function adSlot(facts: AdSlotFacts): Promise<AdServeResponse> {
  const platform = clientPlatform();
  try {
    return await api(
      {
        path: `/ads/serve${query({
          placement: facts.placement,
          platform,
          pageSubjectId: facts.pageSubjectId,
          categoryId: facts.categoryId,
          locationId: facts.locationId,
          count: facts.count,
        })}`,
        platform,
      },
      AdServeResponseSchema,
    );
  } catch {
    return EMPTY_AD_SLOT;
  }
}

/**
 * Report a sponsored unit's click (`POST /ads/clicks`, `ADS-1`).
 *
 * Fire and forget: the caller has already navigated, and a click that could
 * not be reported is a click nobody is charged for — the failure the
 * advertiser can afford. The answer (the destination) is the screen the
 * person is already on, so it is read by nobody. An editorial sponsored slot
 * carries no impression (it is not billed), and a malformed one would be a 400
 * nobody reads, so neither is sent.
 *
 * With the session when there is one — the API keys its per-viewer click rules
 * on the account (q509) — and the platform header.
 */
export function reportAdClick(impressionId: string | undefined): void {
  if (impressionId === undefined || !AdImpressionIdSchema.safeParse(impressionId).success) return;
  void api(
    {
      method: 'POST',
      path: '/ads/clicks',
      body: { impressionId },
      platform: clientPlatform(),
    },
    AdClickResponseSchema,
  ).catch(() => undefined);
}

/**
 * The counter code of a clicked organization unit (`POST /ads/counter-codes`,
 * q987 · TASK-101p): minted on the first ask, the same code after. A visitor
 * may ask, so the session is sent only when there is one; a refusal throws
 * for the caller to word (`unknown_unit`, `outside_window` — the offer is over).
 */
export async function counterCode(unitId: string): Promise<AdCounterCode> {
  return api(
    {
      method: 'POST',
      path: '/ads/counter-codes',
      body: { unitId },
      platform: clientPlatform(),
    },
    AdCounterCodeSchema,
  );
}
