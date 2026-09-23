import 'server-only';

/**
 * The guest experience survey a visit is texted a link to (`REV-3`, feature
 * map §16 row 8; P85d's API, ADR-102).
 *
 * ## The link is the whole identity, and this never sends a session
 *
 * `GET /surveys?t=` is `@Public()`. Whoever ate the meal is very often not the
 * account that booked the table — a party of four has one reservation and four
 * opinions — so there is deliberately no signed-in twin of this page and no
 * account to attach the answer to. The token in the query is the credential,
 * exactly as P53's invitation and P77's pay link are.
 *
 * ## Reading never spends it
 *
 * The route only looks. That is why there are just two outcomes here: the
 * survey, or "this link is not valid". An **expired** link still reads and
 * says so in `status`, because somebody who followed a text message a week
 * late deserves a sentence rather than a 404 — only the *answer* is refused
 * (409 once answered, 410 once lapsed), and the page renders those from the
 * action's own result.
 *
 * ## A forged token and an unknown one are the same answer
 *
 * The API makes them identical on purpose, and so does this: a guesser learns
 * nothing from the difference. `looksLikeBearerToken` is checked server-side
 * before any row is read, so a malformed `?t=` costs nothing either.
 */

import { GuestSurveyViewSchema, type GuestSurveyView } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';

export type LinkSurvey =
  { readonly kind: 'ok'; readonly view: GuestSurveyView } | { readonly kind: 'not_found' };

/**
 * The survey behind a link.
 *
 * The path carries the token, so a failure names the **route** and never the
 * path — a log line with a live credential in it is a credential in a log
 * (`SENSITIVE_KEYS` already covers `t` on the API side; this is the same rule
 * on this one).
 */
export async function surveyByLink(token: string | undefined): Promise<LinkSurvey> {
  if (token === undefined || token.length === 0 || token.length > 64) {
    return { kind: 'not_found' };
  }

  try {
    const payload = await apiFetch<unknown>({
      path: `/surveys?${new URLSearchParams({ t: token }).toString()}`,
      forward: await forwardedFromHeaders(),
    });
    const parsed = GuestSurveyViewSchema.safeParse(payload);
    if (!parsed.success) {
      throw new Error('The API answered GET /surveys with a shape this app does not recognise.');
    }
    return { kind: 'ok', view: parsed.data };
  } catch (error) {
    if (!(error instanceof ApiError)) throw error;
    // 400 is the token DTO refusing a shape; 404 is every other way a token
    // names nothing. One sentence covers both, which is the API's own posture.
    if (error.status === 404 || error.status === 400) return { kind: 'not_found' };
    throw error;
  }
}
