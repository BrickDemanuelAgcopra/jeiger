/**
 * Following an affiliate link on the phone, and claiming it at sign-in
 * (TASK-106s · `MON-4`; ADR-164 §3, PRD §12 q1139) — the web's TASK-106p half,
 * with the secure store where the web has its `HttpOnly` cookie.
 *
 * A partner shares `https://jeiger.app/a/<code>` (`affiliateLinkUrl`). Where the
 * app is installed the OS hands that to `app/a/[code].tsx` through the
 * universal-link association, and the screen calls {@link followAffiliateLink}:
 *
 * 1. **Record the click** — `POST /affiliate-clicks` with `surface: 'phone'`,
 *    sent **without an `Authorization` header** (`fetchJson`, not `api`). The
 *    route is public and its only credential is the code; the velocity check
 *    keys on the network the request arrives from, which on a phone is the
 *    phone. A signed-in phone claims separately (step 3), so the click route
 *    never sees a token and never needs a refresh-and-retry.
 * 2. **Keep its id** in the secure store until its window closes, in the
 *    format and under the rules the web's cookie uses (contracts'
 *    `keepAffiliateClick`: up to ten, newest last, because attribution picks
 *    the last click *covering* the purchase and a later link to another
 *    product must not erase an earlier one).
 * 3. **Claim** — {@link claimKeptClicks} with the session's token, now when
 *    signed in, and otherwise from `adoptSession`: the one place every sign-in,
 *    registration, MFA, phone sign-in and refresh on this app ends. A claim is
 *    answered 204 whatever happened (`affiliateClaimAnswered`), so an answered
 *    id is dropped and only one the API could not be asked about is kept for
 *    the next session.
 *
 * Every read-modify-write of the kept list runs **one at a time**: a claim
 * that read the list, then wrote back its remainder after a new click was
 * kept, would erase that click. Nothing here throws into a sign-in.
 */

import {
  AffiliateClickSchema,
  affiliateClaimAnswered,
  affiliateTargetPath,
  keepAffiliateClick,
  normalizeAffiliateCode,
  parseKeptAffiliateClicks,
  serializeKeptAffiliateClicks,
  type AffiliateClick,
  type KeptAffiliateClick,
} from '@jeiger/contracts';

import { ApiError, fetchJson, fetchVoid } from './api/http';
import { loadAffiliateClicks, saveAffiliateClicks } from './session/secure-store';

/** Where following a link ends: the target's screen, or why there is none. */
export type FollowedAffiliateLink =
  | { readonly kind: 'ok'; readonly path: string }
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'failed' };

let queue: Promise<unknown> = Promise.resolve();

/** Run `task` after every earlier one has finished, whatever they ended in. */
function serially<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/** Resolves once every queued keep and claim has finished. A test seam. */
export function affiliateClicksSettled(): Promise<void> {
  return serially(async () => {});
}

async function keptNow(now: number): Promise<{
  stored: string | null;
  kept: readonly KeptAffiliateClick[];
}> {
  const stored = await loadAffiliateClicks();
  return { stored, kept: parseKeptAffiliateClicks(stored, now) };
}

async function store(kept: readonly KeptAffiliateClick[]): Promise<void> {
  await saveAffiliateClicks(kept.length === 0 ? null : serializeKeptAffiliateClicks(kept));
}

/**
 * Record a followed link, keep its click id, and say where to land.
 *
 * A code that cannot be one is `unavailable` without a request, so a mistyped
 * link spends nothing in the token-guessing throttle. The API answers every
 * link that cannot be followed with one reason (404 `unknown_code`, or 403
 * where the program is switched off) — `unavailable`, never more, so a code
 * cannot be probed (q1112). No answer, a 5xx or a body that does not parse is
 * `failed`, which the screen offers to try again.
 *
 * @param token the session's access token, or `null` signed out — asked only
 * after the click is kept, and then claimed with in the background.
 */
export async function followAffiliateLink(
  code: string | undefined,
  token: () => Promise<string | null>,
): Promise<FollowedAffiliateLink> {
  const normal = code === undefined ? null : normalizeAffiliateCode(code);
  if (normal === null) return { kind: 'unavailable' };

  let click: AffiliateClick;
  try {
    click = await fetchJson(
      { method: 'POST', path: '/affiliate-clicks', body: { code: normal, surface: 'phone' } },
      AffiliateClickSchema,
    );
  } catch (error) {
    const gone = error instanceof ApiError && (error.status === 404 || error.status === 403);
    return { kind: gone ? 'unavailable' : 'failed' };
  }

  await serially(async () => {
    const now = Date.now();
    const { kept } = await keptNow(now);
    await store(
      keepAffiliateClick(
        kept,
        { clickId: click.clickId, expiresAt: Date.parse(click.expiresAt) },
        now,
      ),
    );
  });

  const current = await token().catch(() => null);
  if (current !== null) void claimKeptClicks(current);

  return { kind: 'ok', path: affiliateTargetPath(click) };
}

/**
 * Claim every kept click for the account this token belongs to.
 *
 * Never throws and never waits on anything a sign-in needs: the caller does
 * not await it (`adoptSession`), and a partner's click is no reason for
 * signing in to fail.
 */
export function claimKeptClicks(accessToken: string): Promise<void> {
  return serially(async () => {
    const now = Date.now();
    const { stored, kept } = await keptNow(now);
    if (kept.length === 0) {
      // Closed windows and anything unreadable go with the first sign-in.
      if (stored !== null) await saveAffiliateClicks(null);
      return;
    }

    const answered = await Promise.all(
      kept.map(async (click) => {
        try {
          await fetchVoid({
            method: 'POST',
            path: `/affiliate-clicks/${encodeURIComponent(click.clickId)}/claim`,
            body: {},
            accessToken,
          });
          return true;
        } catch (error) {
          return affiliateClaimAnswered(error instanceof ApiError ? error.status : null);
        }
      }),
    );
    await store(kept.filter((_, index) => !answered[index]));
  }).catch(() => {
    // A keychain that could not be read is the same as nothing kept.
  });
}
