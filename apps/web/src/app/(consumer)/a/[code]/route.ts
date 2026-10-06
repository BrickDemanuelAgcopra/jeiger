/**
 * `/a/:code` — following an affiliate link (TASK-106p · `MON-4`; feature map
 * §39 "tracking codes, cookie windows"; ADR-164 §3). The path is contracts'
 * `affiliateLinkPath`, which is also how the API builds the `url` a partner
 * copies from its dashboard.
 *
 * ## A GET that writes, on purpose
 *
 * A link is followed from another site, an email or a message, so it is a
 * top-level GET, and recording the click is the point of it — the shape of
 * every affiliate redirect. Nothing here acts for anybody: the API route is
 * public, its only credential is the code, it sits in the token-guessing
 * throttle, and it answers a velocity or self-referral click exactly like a
 * good one (q1112). The client address and the edge's country are forwarded
 * (`forwardedFrom`) because the velocity check keys on the network.
 *
 * ## The click id waits in an `HttpOnly` cookie
 *
 * Only a claimed click can credit a purchase, and a visitor following a link
 * is usually signed out. So the answered click id is kept in
 * `AFFILIATE_CLICKS_COOKIE` (several, each with its own window — see
 * `lib/affiliate-clicks.ts`) for as long as its window is open, and
 * `writeSession` claims them at sign-in. A signed-in visitor's token is sent
 * too, and the API claims the click for them in the same call; the cookie is
 * still written, because a lapsed token is ignored on a public route and the
 * next refresh will then claim it (a second claim by the same account changes
 * nothing).
 *
 * ## Where it lands
 *
 * On the target's public page (`affiliateTargetPath`: `/products/:id` or
 * `/businesses/:id`, which move on to the listing). A link that cannot be
 * followed — any code the API answers `unknown_code`, the program switched off
 * here, or a code that is not one — lands on `/a?link=unavailable`, a
 * sentence; an API that could not be reached on `/a?link=failed`. The code is
 * never echoed.
 */

import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import {
  AffiliateClickSchema,
  affiliateTargetPath,
  normalizeAffiliateCode,
} from '@jeiger/contracts';

import {
  keepClick,
  keptClicksMaxAge,
  parseKeptClicks,
  serializeKeptClicks,
} from '@/lib/affiliate-clicks';
import { AFFILIATE_CLICKS_COOKIE, cookiesAreSecure, httpOnlyFlags } from '@/lib/cookies';
import { rawApiFetch } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import { serverEnv } from '@/lib/server/env';
import { accessToken } from '@/lib/server/session';

/**
 * A relative `Location` (RFC 9110 §10.2.2): behind the standalone server
 * `request.url` carries the bind address (`0.0.0.0`), which no browser can
 * follow, and the paths here are always this app's own.
 */
function land(path: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: path, 'Cache-Control': 'no-store' },
  });
}

function dead(failure: 'unavailable' | 'failed'): NextResponse {
  return land(`/a?link=${failure}`);
}

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ code: string }> },
): Promise<NextResponse> {
  const { code } = await context.params;

  let normal: string | null;
  try {
    normal = normalizeAffiliateCode(decodeURIComponent(code));
  } catch {
    normal = null;
  }
  if (normal === null) return dead('unavailable');

  const token = await accessToken();
  let answer: Response;
  try {
    answer = await rawApiFetch({
      method: 'POST',
      path: '/affiliate-clicks',
      body: { code: normal, surface: 'web' },
      ...(token === undefined ? {} : { accessToken: token }),
      forward: forwardedFrom(request),
    });
  } catch {
    return dead('failed');
  }
  if (!answer.ok) {
    return dead(answer.status === 404 || answer.status === 403 ? 'unavailable' : 'failed');
  }

  const click = AffiliateClickSchema.safeParse(await answer.json().catch(() => null));
  if (!click.success) return dead('failed');

  const now = Date.now();
  const store = await cookies();
  const kept = keepClick(
    parseKeptClicks(store.get(AFFILIATE_CLICKS_COOKIE)?.value, now),
    { clickId: click.data.clickId, expiresAt: Date.parse(click.data.expiresAt) },
    now,
  );

  const response = land(affiliateTargetPath(click.data));
  if (kept.length > 0) {
    response.cookies.set(
      AFFILIATE_CLICKS_COOKIE,
      serializeKeptClicks(kept),
      httpOnlyFlags({
        secure: cookiesAreSecure(serverEnv().NEXT_PUBLIC_SITE_URL),
        maxAge: keptClicksMaxAge(kept, now),
      }),
    );
  }
  return response;
}
