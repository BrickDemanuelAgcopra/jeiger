/**
 * Recommend a profile to a friend (`PROF-6`; P87f, over P87d's API; ADR-109).
 *
 * §2 calls it an **app-only deep link**, so this is the surface the feature was
 * written for: the phone mints the link, hands it to the OS share sheet, and
 * opens the one a friend sends back.
 *
 * ## The link is answered once and never stored
 *
 * `POST /profiles/:userId/recommendations` is the only answer that carries the
 * URL — the row keeps a SHA-256 — so the screen shares it at once and drops
 * it. Minting again makes a **second** link and leaves the first working: a
 * recommendation is a message to a particular friend, not a switch (q674).
 *
 * ## Reading never spends it; the answer does
 *
 * `GET /recommendations?t=` is idempotent, because a link is read by things
 * that are not a decision — a preview fetcher, a double tap, a backgrounded
 * app, a retry. `POST /recommendations/accept` spends it, and is the only
 * thing that says whose profile it is.
 *
 * Both routes need a **session**, which is where this parts company with every
 * other bearer link on the platform: an invitation names an event and a gift
 * code names a product, while this names a *person*, and a profile is
 * signed-in only (q51). So a 401 here is the session rather than the link, and
 * the landing screen says so.
 */

import {
  ProfileRecommendationAcceptedSchema,
  ProfileRecommendationCreatedSchema,
  ProfileRecommendationSchema,
  ProfileRecommendationViewSchema,
  looksLikeRecommendationToken,
  type ProfileRecommendation,
  type ProfileRecommendationAccepted,
  type ProfileRecommendationCreated,
  type ProfileRecommendationView,
} from '@jeiger/contracts';
import { z } from 'zod';

import { api, query } from './client';

/**
 * `GET /me/recommendations` answers a **bare array**, not `{ items }`.
 *
 * Spelled out here rather than assumed: `GET /ads/packages` and
 * `GET /me/ads/promotions` both wrap theirs, and a client that guessed at a
 * uniform envelope would parse this one as a failure. P51's family, caught by
 * reading the controller rather than by a gate.
 */
const SentRecommendationsSchema = z.array(ProfileRecommendationSchema);

/** Recommend somebody's profile. The answer is the only place the link exists. */
export async function recommendProfile(userId: string): Promise<ProfileRecommendationCreated> {
  return api(
    { method: 'POST', path: `/profiles/${encodeURIComponent(userId)}/recommendations` },
    ProfileRecommendationCreatedSchema,
  );
}

/**
 * Read a link without spending it.
 *
 * The shape is checked before the call, so a truncated or pasted-over token
 * costs a regular expression rather than a request — and the API's own
 * `@Matches` would answer 400 for it, which is a worse sentence than "this
 * link does not work".
 */
export async function readRecommendation(token: string): Promise<ProfileRecommendationView> {
  if (!looksLikeRecommendationToken(token)) {
    throw new TypeError('That is not a recommendation link.');
  }
  return api({ path: `/recommendations${query({ t: token })}` }, ProfileRecommendationViewSchema);
}

/**
 * Accept it — the act that spends it and names the account.
 *
 * The token travels in the **body**, not the query string, so the spendable
 * half stays out of anything that logs a URL.
 */
export async function acceptRecommendation(token: string): Promise<ProfileRecommendationAccepted> {
  if (!looksLikeRecommendationToken(token)) {
    throw new TypeError('That is not a recommendation link.');
  }
  return api(
    { method: 'POST', path: '/recommendations/accept', body: { t: token } },
    ProfileRecommendationAcceptedSchema,
  );
}

/** The links this account has sent. None of them carries its link. */
export async function sentRecommendations(): Promise<readonly ProfileRecommendation[]> {
  return api({ path: '/me/recommendations' }, SentRecommendationsSchema);
}

/** Withdraw one. Idempotent, and deliberately never gated by the feature flag. */
export async function revokeRecommendation(id: string): Promise<ProfileRecommendation> {
  return api(
    { method: 'DELETE', path: `/me/recommendations/${encodeURIComponent(id)}` },
    ProfileRecommendationSchema,
  );
}
