import 'server-only';

/**
 * This deployment's own public origin.
 *
 * Needed wherever a page has to produce an **absolute** URL: a canonical link,
 * an Open Graph tag, the `@id` in a `LocalBusiness` JSON-LD block, and the
 * share sheet. A relative path is right everywhere else and is what the rest of
 * this app uses.
 *
 * It is `NEXT_PUBLIC_SITE_URL` rather than the request's `Host` header, and the
 * difference matters: `Host` is attacker-controlled, and a canonical tag or a
 * JSON-LD `@id` built from it is how a listing page ends up declaring itself
 * canonical at somebody else's domain. The same value already decides whether
 * cookies are `Secure` (`cookiesAreSecure`) and whether a mutation is
 * same-origin (`assertSameOrigin`), so there is one answer to "where is this
 * app" rather than three.
 */

import { serverEnv } from '@/lib/server/env';

/** The origin, with no trailing slash. */
export function publicSiteUrl(): string {
  return serverEnv().NEXT_PUBLIC_SITE_URL.replace(/\/+$/u, '');
}

/** An absolute URL for a path on this site. */
export function absoluteUrl(path: string): string {
  return `${publicSiteUrl()}${path.startsWith('/') ? path : `/${path}`}`;
}
