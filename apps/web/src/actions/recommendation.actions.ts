'use server';

/**
 * Recommending a profile to a friend — three writes (`PROF-6`; P87e, over
 * P87d's API; ADR-109).
 *
 * P28's four steps in each: same-origin + CSRF, the contracts schema, the
 * session, then the API.
 *
 * - {@link recommendProfile} mints the link and **answers it**. It is the only
 *   answer that ever carries the URL — the row keeps a SHA-256 — so the panel
 *   shows it from this result and never re-reads it.
 * - {@link acceptRecommendation} spends it and **redirects** to the profile it
 *   names, because that is the whole point of accepting and a success message
 *   on a page about to be replaced is copy to delete (P52, and P83d's third
 *   answer to "a form whose success removes it").
 * - {@link revokeRecommendation} turns one off and **redirects** back to the
 *   list, whose row it has just changed.
 *
 * ## The token travels in the form body
 *
 * Accepting posts `t` as a field rather than reading it off the URL a second
 * time — the P53 arrangement — so nothing about the write depends on the
 * address bar, and a CSRF token plus same-origin is what authorises it on top
 * of the session the API already requires.
 */

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  IdSchema,
  ProfileRecommendationAcceptedSchema,
  ProfileRecommendationCreatedSchema,
  looksLikeRecommendationToken,
  type ProfileRecommendationCreated,
} from '@jeiger/contracts';

import { failure, success, type ActionFailure, type ActionResult } from '@/actions/action-result';
import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { assertCsrf, assertSameOrigin, CSRF_FIELD, CsrfError } from '@/lib/server/csrf';
import { accessToken } from '@/lib/server/session';

/** Where accepting lands: the profile, at last named. */
const profilePath = (userId: string): string => `/u/${encodeURIComponent(userId)}`;

/**
 * Where revoking lands: the list it changed.
 *
 * A `'use server'` module may only export async functions, so the path is a
 * private constant here and `lib/recommendation-view.ts` is where a component
 * reads it from.
 */
const SENT_RECOMMENDATIONS_PATH = '/settings/recommendations';

async function guard(form: FormData): Promise<ActionFailure | { token: string }> {
  try {
    await assertSameOrigin();
    await assertCsrf(form.get(CSRF_FIELD));
  } catch (error) {
    if (error instanceof CsrfError) return failure(error.message, { code: 'forbidden' });
    throw error;
  }
  const token = await accessToken();
  if (token === undefined)
    return failure('Please sign in to do that.', { code: 'unauthenticated' });
  return { token };
}

function isFailure(value: ActionFailure | { token: string }): value is ActionFailure {
  return 'ok' in value;
}

function field(form: FormData, name: string): string | undefined {
  const value = form.get(name);
  if (typeof value !== 'string' || value.trim().length === 0) return undefined;
  return value.trim();
}

/** The API's refusal, keeping its reason (`sharing_off`, `recommendation_used`, `flag`…). */
function fromApi(error: unknown, fallback: string): ActionFailure {
  if (error instanceof ApiError) {
    return failure(error.envelope.message || fallback, {
      fieldErrors: error.fieldErrors,
      code: error.denyReason ?? error.code,
    });
  }
  return failure(fallback);
}

/**
 * `POST /profiles/:userId/recommendations` — mint a link for one friend.
 *
 * Minting again makes a **second** link and leaves the first working: a
 * recommendation is a message to a particular person, and rotating would tell
 * the first recipient that the sender turned it off (PRD §12 q674).
 */
export async function recommendProfile(
  _previous: ActionResult<ProfileRecommendationCreated> | undefined,
  form: FormData,
): Promise<ActionResult<ProfileRecommendationCreated>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const userId = IdSchema.safeParse(field(form, 'userId'));
  if (!userId.success) return failure('That profile could not be found.');

  try {
    return success(
      ProfileRecommendationCreatedSchema.parse(
        await apiFetch<unknown>({
          method: 'POST',
          path: `/profiles/${encodeURIComponent(userId.data)}/recommendations`,
          accessToken: guarded.token,
          forward: await forwardedFromHeaders(),
        }),
      ),
    );
  } catch (error) {
    return fromApi(error, 'This profile could not be recommended.');
  }
}

/**
 * `POST /recommendations/accept` — spend the link and go to the profile.
 *
 * Accepting again from the same account answers the same profile with
 * `accepted: false`, so a retry after a dropped response lands on the profile
 * rather than on an error.
 */
export async function acceptRecommendation(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const token = field(form, 't');
  // The shape we mint, checked before a request: a truncated or guessed link
  // costs a regular expression rather than a round trip and a throttle slot.
  if (!looksLikeRecommendationToken(token)) return failure('This link does not work.');

  let userId: string;
  try {
    userId = ProfileRecommendationAcceptedSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/recommendations/accept',
        body: { t: token },
        accessToken: guarded.token,
        forward: await forwardedFromHeaders(),
      }),
    ).userId;
  } catch (error) {
    return fromApi(error, 'This link does not work.');
  }
  // Outside the try: `redirect()` works by throwing.
  redirect(profilePath(userId));
}

/**
 * `DELETE /me/recommendations/:id` — turn off a link you sent.
 *
 * Idempotent, and deliberately not behind the feature flag: switching the
 * capability off must stop new introductions, not strip somebody of the
 * ability to withdraw one they already made.
 */
export async function revokeRecommendation(
  _previous: ActionResult<null> | undefined,
  form: FormData,
): Promise<ActionResult<null>> {
  const guarded = await guard(form);
  if (isFailure(guarded)) return guarded;

  const id = IdSchema.safeParse(field(form, 'id'));
  if (!id.success) return failure('That link could not be found.');

  try {
    await apiFetch<unknown>({
      method: 'DELETE',
      path: `/me/recommendations/${encodeURIComponent(id.data)}`,
      accessToken: guarded.token,
      forward: await forwardedFromHeaders(),
    });
  } catch (error) {
    return fromApi(error, 'This link could not be turned off.');
  }
  /*
   * **Both**, and neither is enough alone — P85e's rule, on a shape it had not
   * met: the destination differs from the page the action was called on only
   * by a **query string**, so the App Router serves the same segment from its
   * cache and the row this write just changed is still drawn as it was. The
   * spec caught it as a `waitForURL` that timed out while the API log showed
   * the DELETE completing (PRD §12 q685).
   */
  revalidatePath(SENT_RECOMMENDATIONS_PATH);
  redirect(`${SENT_RECOMMENDATIONS_PATH}?revoked=1`);
}
