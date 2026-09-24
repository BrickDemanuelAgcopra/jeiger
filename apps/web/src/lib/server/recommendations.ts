import 'server-only';

/**
 * Recommending a profile to a friend, as this app reads it (`PROF-6`, feature
 * map §2 row 22; P87e, over P87d's API; ADR-109).
 *
 * ## The one bearer link on this platform that needs a session
 *
 * An invitation, a gift code, a pay link and a survey are answered by somebody
 * who may have no account. A recommendation names a **profile**, and a profile
 * is signed-in only on purpose (PRD §12 q51) — so both `GET /recommendations`
 * and `POST /recommendations/accept` are authenticated, and this app's landing
 * page carries the recipient to sign in rather than showing them anything.
 *
 * That is also what makes the link honestly "app-only", which is §2's word for
 * it: the web page has nothing to draw but two display names and an invitation
 * to open the app.
 *
 * ## Reading never spends it
 *
 * A link is read by things that are not a decision — a messaging app's preview
 * fetcher, a double tap, a backgrounded tab, a retry — so `read` is idempotent
 * and only the accept burns it. This module therefore reads on every render
 * without a second thought, which is the whole point of the split.
 *
 * ## Three ends, three sentences
 *
 * 404 forged, 410 revoked or expired, 409 already answered. Each is a
 * `LinkState` the page words (the P53 rule for a page opened from a message),
 * never a `notFound()` — and the three are deliberately told apart here and
 * deliberately *not* told apart by the API when the difference would confirm
 * that an account exists.
 */

import {
  ProfileRecommendationSchema,
  ProfileRecommendationViewSchema,
  RECOMMENDATION_LINK_REFUSALS,
  type ProfileRecommendation,
  type ProfileRecommendationView,
  type RecommendationLinkRefusal,
} from '@jeiger/contracts';
import { z } from 'zod';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

/** What reading a link answered: the view, or which of the three ends it hit. */
export type LinkState =
  | { readonly kind: 'ok'; readonly view: ProfileRecommendationView }
  | { readonly kind: 'signed_out' }
  | { readonly kind: RecommendationLinkRefusal };

function parse<T>(route: string, schema: z.ZodType<T>, payload: unknown): T {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    throw new Error(`The API answered ${route} with a shape this app does not recognise.`);
  }
  return parsed.data;
}

/**
 * Which end a failed read hit.
 *
 * The API names it in `details.reason`; the status alone is not enough,
 * because 410 covers both "turned off" and "expired" and a page that could not
 * tell them apart would tell somebody their link had expired when the sender
 * withdrew it.
 */
function endOf(error: unknown): RecommendationLinkRefusal {
  if (!(error instanceof ApiError)) return 'recommendation_not_found';
  const reason = error.denyReason;
  return (RECOMMENDATION_LINK_REFUSALS as readonly string[]).includes(reason ?? '')
    ? (reason as RecommendationLinkRefusal)
    : 'recommendation_not_found';
}

/**
 * `GET /recommendations?t=` — who recommended whom, and nothing else.
 *
 * No account id, no photograph, no bio: which account the link names is
 * disclosed by **accepting** it and by nothing before that.
 */
export async function recommendationByLink(token: string | undefined): Promise<LinkState> {
  if (token === undefined || token.length === 0) return { kind: 'recommendation_not_found' };
  const session = await accessToken();
  if (session === undefined) return { kind: 'signed_out' };

  try {
    return {
      kind: 'ok',
      view: parse(
        'GET /recommendations',
        ProfileRecommendationViewSchema,
        await apiFetch<unknown>({
          path: `/recommendations?t=${encodeURIComponent(token)}`,
          accessToken: session,
          forward: await forwardedFromHeaders(),
        }),
      ),
    };
  } catch (error) {
    /*
     * A **401** is the session, not the link. The proxy sends a signed-out
     * visitor to sign in before this page renders, so what reaches here is a
     * cookie whose token has expired or been revoked — and telling somebody
     * their friend's link does not work, when what happened is that their
     * session ended, is the wrong sentence and sends them to the wrong remedy.
     * The link is still unspent either way: reading never spends it.
     */
    if (error instanceof ApiError && error.status === 401) return { kind: 'signed_out' };
    return { kind: endOf(error) };
  }
}

const RecommendationListSchema = z.array(ProfileRecommendationSchema);

/**
 * `GET /me/recommendations` — the links this account has sent and what became
 * of each.
 *
 * None of them carries its link: that was shown once, when it was minted.
 */
export async function myRecommendations(): Promise<readonly ProfileRecommendation[] | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  try {
    return parse(
      'GET /me/recommendations',
      RecommendationListSchema,
      await apiFetch<unknown>({
        path: '/me/recommendations',
        accessToken: token,
        forward: await forwardedFromHeaders(),
      }),
    );
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 400)) return null;
    throw error;
  }
}
