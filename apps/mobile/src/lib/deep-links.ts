/**
 * One stored path, two surfaces, one screen (PDD §12's last line).
 *
 * > "deep links follow `jeiger://` (mobile) and `https://jeiger.app/…` (web)
 * > with universal-link association; the Play button and invitation forms
 * > resolve to the correct surface"
 *
 * `buildDeepLinks` in `@jeiger/contracts` is the *server's* half — it turns a
 * notification template's rendered path into both URLs, and it already exists
 * because three modules needed it. This is the mobile half: turning either URL
 * back into a route.
 *
 * ## Why this is a function rather than Expo Router's built-in handling
 *
 * Expo Router maps a URL path to a file path automatically, and for a link the
 * OS hands to the app that is enough. But two of the three ways a link arrives
 * here are *not* the OS opening the app:
 *
 * - A **push payload** carries `data.deepLink`, which is a `jeiger://…` string
 *   the app has to route itself (`push.processor.ts` sends it as data rather
 *   than as text in the body, for exactly this).
 * - A **share sheet** hands back an `https://jeiger.app/…` URL that another
 *   part of the app may want to open internally rather than in a browser.
 *
 * So the parse has to exist as a value, not only as a router behaviour. Having
 * one function means the push handler and the router agree about what
 * `jeiger://i/abc` means.
 *
 * ## A path from a link is untrusted, and is checked against the same allow-list
 *
 * `DeepLinkTemplateSchema` is what `buildDeepLinks` validates a *rendered* path
 * against on the server. The same schema runs here, because the string arriving
 * from a push payload or a pasted URL is not one this app built: a link of
 * `jeiger://../../admin` or one carrying a full `http://evil.example` would
 * otherwise be handed to `router.push`, which happily navigates to whatever it
 * is given.
 */

import { DeepLinkTemplateSchema } from '@jeiger/contracts';

import { siteBaseUrl } from './env';

/** The scheme `app.config.ts` registers, and `notification.deep_link_scheme`. */
export const APP_SCHEME = 'jeiger';

/**
 * A `jeiger://…` or `https://jeiger.app/…` URL as an in-app path.
 *
 * @returns the path (`/events/1`), or `null` when the link is not one of ours
 * or does not survive the allow-list. `null` is a *route to the home screen*
 * decision for the caller, never a crash: a stale link in a two-year-old email
 * should open the app, not break it.
 */
export function pathFromDeepLink(link: string, siteOrigin = siteBaseUrl()): string | null {
  const trimmed = link.trim();
  if (trimmed.length === 0) return null;

  let candidate: string;

  if (trimmed.startsWith(`${APP_SCHEME}://`)) {
    // `jeiger://events/1` → `/events/1`. The scheme's `//` swallowed the
    // leading slash on the way out (see `buildDeepLinks`), so it goes back.
    candidate = `/${trimmed.slice(`${APP_SCHEME}://`.length)}`;
  } else {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      // Not a URL at all. A bare path is accepted, because that is what a
      // notification's `linkApp` degrades to when the scheme is missing.
      candidate = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
      return validate(candidate);
    }

    // An https link is only ours if the origin matches. Without this check a
    // push carrying `https://evil.example/events/1` would be routed as
    // `/events/1` — harmless here, but the same leniency is how an in-app
    // browser ends up loading somebody else's page.
    if (url.origin !== new URL(siteOrigin).origin) return null;
    candidate = `${url.pathname}${url.search}`;
  }

  return validate(candidate);
}

/**
 * The other direction: an in-app path as the link to share.
 *
 * The https form, because that is what survives being pasted anywhere — the
 * universal-link association is what makes it open the app when it can. The
 * `jeiger://` form is what a *push* carries, and the server builds that.
 */
export function shareUrlFor(path: string, siteOrigin = siteBaseUrl()): string | null {
  const validated = validate(path.startsWith('/') ? path : `/${path}`);
  if (validated === null) return null;
  return `${siteOrigin.replace(/\/+$/u, '')}${validated}`;
}

/**
 * The allow-list, shared with the server.
 *
 * Stripping the query first: `DeepLinkTemplateSchema` describes a *path*, and a
 * legitimate link can carry `?from=push`. The query is then re-attached only if
 * the path itself passed.
 */
function validate(candidate: string): string | null {
  const [path = '', search] = candidate.split('?');
  const parsed = DeepLinkTemplateSchema.safeParse(path);
  if (!parsed.success) return null;

  return search === undefined || search.length === 0 ? parsed.data : `${parsed.data}?${search}`;
}
