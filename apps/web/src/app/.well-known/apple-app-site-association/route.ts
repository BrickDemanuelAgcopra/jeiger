/**
 * `/.well-known/apple-app-site-association` — universal-link association (iOS).
 *
 * PDD §12: "deep links follow `jeiger://` (mobile) and `https://jeiger.com/…`
 * (web) with universal-link association; the Play button and invitation forms
 * resolve to the correct surface." CLAUDE.md names this file and its Android
 * counterpart as P28's to serve.
 *
 * ## Why it is a route handler and not a file in `public/`
 *
 * Two reasons, and the second is the one that matters:
 *
 * 1. Apple requires it served as `application/json` with **no extension** in
 *    the path. A static file named `apple-app-site-association` is served by
 *    Next as `application/octet-stream`, and iOS silently ignores it — a
 *    failure with no error anywhere.
 * 2. The team and bundle identifiers differ per deployment. Baking a production
 *    team id into a file in the repository would mean every environment claims
 *    the same app, and a staging domain would open the production build.
 *
 * ## It is public, uncredentialed, and must stay that way
 *
 * Apple's CDN fetches it with no cookies and no user agent worth trusting, so
 * `proxy.ts` excludes `/.well-known` from both the auth redirect and the
 * matcher. A redirect here is an association that silently never happens.
 *
 * ## Unset identifiers answer an empty association, not a 404
 *
 * A 404 and an empty `details` array mean the same thing to iOS — no links are
 * claimed — but the empty document is honest about the endpoint existing, and
 * makes "the variable is not set" distinguishable from "the route is missing"
 * when somebody is debugging why a link opened Safari. PRD §12 records the
 * identifiers themselves as still open.
 */

import { connection, NextResponse } from 'next/server';

/**
 * The paths the iOS app claims.
 *
 * Deliberately **not** `["*"]`. Claiming every path means the app opens for the
 * marketing site, the privacy policy and any future page nobody thought about —
 * and, more importantly, for the OAuth callback, which must complete in the
 * browser that started it. The list is the set of destinations
 * `buildDeepLinks` can produce plus the invitation short link.
 */
const CLAIMED_PATHS: readonly string[] = [
  '/i/*',
  '/events/*',
  '/groups/*',
  '/businesses/*',
  '/products/*',
  '/p/*',
  '/games/*',
  /*
   * P30: the Play deep link. P57 sends `https://jeiger.com/play/{gameId}` in
   * `rps.challenge`, `rps.cycle_opened` and the countdown reminders, and
   * `/games/*` above claims a path nothing sends — so the link that exists was
   * the one not claimed, and would have opened Safari rather than the app.
   */
  '/play/*',
  /*
   * TASK-106s: an affiliate link (`affiliateLinkPath`). The phone records the
   * click itself and keeps its id in the secure store until sign-in, so the
   * shared address opens the app where it is installed — the link a partner
   * copies is always the `https` one (ADR-164 §3, PRD §12 q1139).
   */
  '/a/*',
  /*
   * TASK-244g: a tournament's page (`tournamentPath`). The phone draws the
   * player's side — register, a partner's invitation, a waitlist offer, the
   * draw — so a shared tournament link opens the app where it is installed.
   */
  '/tournaments/*',
];

/** Paths the app must never claim, listed first because iOS matches in order. */
const EXCLUDED_PATHS: readonly string[] = [
  '/api/*',
  '/.well-known/*',
  '/auth/*',
  /*
   * TASK-174 (PRD §12 q1282): a Meetup invitation's link. It must reach the
   * browser, which keeps its token as the page's guest pass — the phone has no
   * Meetup RSVP screen yet. Before `/events/*`, which would claim it.
   */
  '/events/*/rsvp',
];

/**
 * `async` and `await connection()`, so this is rendered PER REQUEST.
 *
 * Without it Next prerenders the document into a static `.body` at `next build`
 * — the handler has no request input, so it looks statically optimisable — and
 * bakes in whatever `process.env` held **in the builder**, which is nothing. The
 * pod then receives the correct value from its ConfigMap and serves the empty
 * association regardless, for ever.
 *
 * P41a wired the values through the chart and P41b deployed them; the empty
 * document arrived anyway, and only `smoke.sh`'s shape check noticed. Every
 * layer looked right — the values file, the ConfigMap, the pod's own `printenv`.
 * A value that is read at runtime and discarded is worse than one that was never
 * wired, because there is nothing left to suspect.
 *
 * `connection()` rather than `export const dynamic = 'force-dynamic'`:
 * `next.config.ts` sets `cacheComponents: true`, and Next 16 refuses the route
 * segment config outright under it — "not compatible with
 * `nextConfig.cacheComponents`. Please remove it." `connection()` is its
 * replacement and says the same thing more precisely: this response depends on
 * an actual request. It never resolves during prerendering and resolves
 * immediately when serving.
 *
 * The response still carries its own `Cache-Control: public, max-age=3600`, so
 * the cost is a render rather than a cache.
 */
export async function GET(): Promise<NextResponse> {
  await connection();

  const appId = process.env['APPLE_APP_ID'];

  const details =
    appId === undefined || appId.length === 0
      ? []
      : [
          {
            appIDs: [appId],
            components: [
              ...EXCLUDED_PATHS.map((path) => ({ '/': path, exclude: true })),
              ...CLAIMED_PATHS.map((path) => ({ '/': path, comment: 'JEIGER deep link' })),
            ],
          },
        ];

  return NextResponse.json(
    {
      applinks: { details },
      // Declared empty rather than omitted: the app handles neither today, and
      // an absent key and an empty one are read the same way while being
      // clearer about intent.
      webcredentials: { apps: appId === undefined ? [] : [appId] },
    },
    {
      headers: {
        // Apple requires this exact type, extensionless path notwithstanding.
        'Content-Type': 'application/json',
        // Apple's CDN caches aggressively anyway; an hour keeps a corrected
        // association from taking a day to take effect.
        'Cache-Control': 'public, max-age=3600',
      },
    },
  );
}
