import 'server-only';

/**
 * An organizer's own Event Boost, as this app reads it (`EVT-10`, feature map
 * §11 row 12 and §39; P87e · TASK-087e, over P87a's API; ADR-106).
 *
 * ## Two reads, and only one of them needs a session
 *
 * `GET /ads/packages` is `@Public()` and answers the promotion catalogue
 * **priced for the caller's country** — which the API resolves from the edge
 * headers, so this read forwards them like every other (P75's rule; a package
 * sold only in one market is invisible to a request from nowhere, and that is
 * the correct answer rather than a bug). `GET /me/ads/promotions` is the
 * buyer's own list.
 *
 * ## Why `Read<T>` rather than `T | null`
 *
 * Boosting has the third answer ticketing has. The `event_boost` flag sits on
 * top of `ads` and **both ship off**, and the API answers a 404
 * `boost_unavailable` when either is — deliberately, so an operator's switch
 * does not advertise the feature it has switched off. A surface still has to
 * say something, so the refusal is kept rather than flattened into "no
 * packages". The list and the cancel are never gated (a switch turned off must
 * stop new purchases, not strand money somebody already spent), so those two
 * answer normally whatever the flag says.
 *
 * ## Nothing here prices anything
 *
 * `packagePriceFor` is the contracts' own resolver and the API has already
 * applied it — a package arrives carrying the single price the caller pays.
 * A second arithmetic on this side could only ever disagree with the one that
 * charges.
 */

import {
  AdCampaignListSchema,
  AdPackageListSchema,
  AdServeResponseSchema,
  type AdCampaign,
  type AdPackage,
  type AdPlacement,
  type AdServeResponse,
} from '@jeiger/contracts';
import type { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** A read the API refused on the `can()` pipeline or on the ads module's own rule. */
export interface Refused {
  readonly refused: true;
  readonly status: number;
  /** `can()`'s step (`flag`, `geo`, `plan`…) or the module's own reason. */
  readonly reason: string | undefined;
  readonly message: string;
}

export type Read<T> = T | Refused | null;

export function isRefused<T>(value: Read<T>): value is Refused {
  return typeof value === 'object' && value !== null && 'refused' in value;
}

/**
 * Parse a payload, or throw naming the **route**.
 *
 * Never the path: a campaign id in a log line is a purchase somebody would
 * rather not have named there.
 */
function parse<T>(route: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

/**
 * The one place a status becomes an answer.
 *
 * A **404 carrying a reason** is kept as a refusal rather than turned into
 * `null`: `boost_unavailable` is a 404 on purpose, and a screen that read it as
 * "there are no packages" would tell an organizer the catalogue is empty when
 * the feature is simply off here. A bare 404 — no reason — stays `null`.
 */
function answerOf<T>(error: unknown): Read<T> {
  if (!(error instanceof ApiError)) throw error;
  if (error.status === 404) {
    return error.denyReason === undefined ? null : refusalOf(error);
  }
  if (error.status === 400) return null;
  if ([403, 409, 503].includes(error.status)) return refusalOf(error);
  throw error;
}

function refusalOf(error: ApiError): Refused {
  return {
    refused: true,
    status: error.status,
    reason: error.denyReason,
    message: error.envelope.message,
  };
}

/**
 * The catalogue, priced for wherever this request came from.
 *
 * Signed in or not — the route is `@Public()` — but the token is sent when
 * there is one, because the API's throttler and audit trail would rather know
 * who asked.
 */
export async function promotionPackages(): Promise<Read<readonly AdPackage[]>> {
  const token = await accessToken();
  try {
    return parse(
      'GET /ads/packages',
      AdPackageListSchema,
      await apiFetch<unknown>({
        path: '/ads/packages',
        ...(token === undefined ? {} : { accessToken: token }),
        forward: await forwardedFromHeaders(),
      }),
    ).items;
  } catch (error) {
    return answerOf<readonly AdPackage[]>(error);
  }
}

/** Every boost this account has bought, newest first. Never gated. */
export async function myBoosts(): Promise<Read<readonly AdCampaign[]>> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    return parse(
      'GET /me/ads/promotions',
      AdCampaignListSchema,
      await apiFetch<unknown>({
        path: '/me/ads/promotions',
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    ).items;
  } catch (error) {
    return answerOf<readonly AdCampaign[]>(error);
  }
}

/** What a page tells the ad server about itself (P79's targeting facts). */
export interface AdSlotFacts {
  readonly placement: AdPlacement;
  /** The page's own subject, never advertised on itself. */
  readonly pageSubjectId?: string | undefined;
  readonly categoryId?: string | undefined;
  readonly locationId?: string | undefined;
  readonly count?: number | undefined;
}

/** A slot with nothing in it: what every failure reads as. */
export const EMPTY_AD_SLOT: AdServeResponse = { units: [], adFree: false, upgradePrompt: null };

/**
 * `GET /ads/serve` for one placement (TASK-094a · `ADS-1`, `ADS-2`).
 *
 * **Every failure is an empty slot**, never an error: an advertisement is the
 * one section of a page nobody came for, so an ads outage, a flag switched off
 * or a shape this app does not recognise must cost the page nothing. The
 * failure is not swallowed silently — a drift is logged naming the route — but
 * the page renders without the slot.
 *
 * Signed in or not (the route is `@Public()`), with the token when there is one:
 * `adFree` and the "remove ads" prompt are answers about the viewer's plan. The
 * edge headers are forwarded because placement targeting is by country and
 * place (P75's rule), and the platform is named as a query value — the route's
 * own parameter — rather than left to a header.
 */
export async function adSlot(facts: AdSlotFacts): Promise<AdServeResponse> {
  const query = new URLSearchParams({ placement: facts.placement, platform: 'web' });
  if (facts.pageSubjectId !== undefined) query.set('pageSubjectId', facts.pageSubjectId);
  if (facts.categoryId !== undefined) query.set('categoryId', facts.categoryId);
  if (facts.locationId !== undefined) query.set('locationId', facts.locationId);
  if (facts.count !== undefined) query.set('count', String(facts.count));

  const token = await accessToken();
  try {
    const payload = await apiFetch<unknown>({
      path: `/ads/serve?${query.toString()}`,
      ...(token === undefined ? {} : { accessToken: token }),
      forward: await forwardedFromHeaders(),
    });
    const parsed = AdServeResponseSchema.safeParse(payload);
    if (!parsed.success) {
      console.warn('The API answered GET /ads/serve with a shape this app does not recognise.');
      return EMPTY_AD_SLOT;
    }
    return parsed.data;
  } catch {
    return EMPTY_AD_SLOT;
  }
}
