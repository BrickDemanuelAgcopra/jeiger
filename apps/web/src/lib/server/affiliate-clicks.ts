import 'server-only';

/**
 * Claiming the affiliate clicks this browser kept, for the account that has
 * just been signed in here (TASK-106p · `MON-4`; ADR-164 §3).
 *
 * Called by `writeSession` — the one place every way of signing in on the web
 * ends (the sign-in and registration forms, MFA, passkeys, the phone flow, and
 * a silent refresh). A refresh claims too, and should: a visitor whose access
 * token had lapsed followed the link looking signed out, so the click was
 * kept, and the refresh is the moment the account is known again.
 *
 * `POST /affiliate-clicks/:id/claim` answers 204 whatever happened (the first
 * claim wins, a closed window or someone else's click changes nothing, and an
 * impersonating administrator claims nothing), so an answered claim is
 * finished and its id is dropped. Only a click the API could not be asked
 * about — no answer, or a 5xx — is kept for the next session write.
 *
 * Never throws: signing in must not fail because a partner's click could not
 * be claimed.
 */

import { cookies } from 'next/headers';
import { affiliateClaimAnswered } from '@jeiger/contracts';

import { keptClicksMaxAge, parseKeptClicks, serializeKeptClicks } from '@/lib/affiliate-clicks';
import { AFFILIATE_CLICKS_COOKIE, cookiesAreSecure, httpOnlyFlags } from '@/lib/cookies';
import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { serverEnv } from '@/lib/server/env';

export async function claimKeptClicks(accessToken: string): Promise<void> {
  try {
    const store = await cookies();
    const now = Date.now();
    const kept = parseKeptClicks(store.get(AFFILIATE_CLICKS_COOKIE)?.value, now);
    if (kept.length === 0) {
      if (store.has(AFFILIATE_CLICKS_COOKIE)) store.delete(AFFILIATE_CLICKS_COOKIE);
      return;
    }

    // A second hop hands on the visitor's own headers (q454), as every read does.
    const forward = await forwardedFromHeaders();
    const answered = await Promise.all(
      kept.map(async (click) => {
        try {
          const response = await rawApiFetch({
            method: 'POST',
            path: `/affiliate-clicks/${encodeURIComponent(click.clickId)}/claim`,
            body: {},
            accessToken,
            forward,
          });
          return affiliateClaimAnswered(response.status);
        } catch {
          return affiliateClaimAnswered(null);
        }
      }),
    );
    const unanswered = kept.filter((_, index) => answered[index] !== true);

    if (unanswered.length === 0) {
      store.delete(AFFILIATE_CLICKS_COOKIE);
    } else {
      store.set(
        AFFILIATE_CLICKS_COOKIE,
        serializeKeptClicks(unanswered),
        httpOnlyFlags({
          secure: cookiesAreSecure(serverEnv().NEXT_PUBLIC_SITE_URL),
          maxAge: keptClicksMaxAge(unanswered, now),
        }),
      );
    }
  } catch {
    // A partner's click is never a reason for signing in to fail.
  }
}
