/**
 * Which paths need a session and which do not — the one list `proxy.ts` and
 * every page agree on.
 *
 * **This module has no imports and no side effects.** `proxy.ts` runs on every
 * request, and a route table that pulled in the env parser or a UI component
 * would put both on that path.
 *
 * ## The default is the opposite of the consumer app's
 *
 * `apps/web` enumerates what is *public*, because most of a directory is. Here
 * exactly one path is, and everything else — including a path that does not
 * exist — needs a session. A section added to `lib/nav.ts` tomorrow is
 * therefore guarded the moment it is added, with nobody having to remember to
 * list it. That is the only safe direction for a console whose 404 page would
 * otherwise be the one route anybody could reach.
 */

/** Paths that render for a signed-out visitor. There is one. */
const PUBLIC_PREFIXES: readonly string[] = ['/login'];

/** Paths that are never redirected, whatever the session says. */
const UNGUARDED_PREFIXES: readonly string[] = [
  // A route handler sets its own headers and answers its own failures; a
  // redirect here would break a BFF call mid-flight.
  '/api',
  '/_next',
  '/favicon.ico',
  '/icon',
  '/apple-icon.png',
];

/** Where a signed-in operator is sent if they ask for the sign-in page. */
export const AFTER_SIGN_IN = '/';

/** Where a signed-out visitor is sent, with `?next=` so they land where they meant to. */
export const SIGN_IN_PATH = '/login';

/** The query parameter carrying the path to return to after signing in. */
export const RETURN_TO_PARAM = 'next';

export function isUnguarded(pathname: string): boolean {
  return UNGUARDED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** True for a path a signed-out visitor may see. */
export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((prefix) => isUnder(pathname, prefix));
}

/** True for the sign-in page, which a signed-in operator has no use for. */
export function isAuthPath(pathname: string): boolean {
  return isUnder(pathname, SIGN_IN_PATH);
}

/**
 * Segment-aware prefix match.
 *
 * `/logging` is not under `/log`, and treating it as though it were is how a
 * route becomes unexpectedly public.
 */
function isUnder(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * A `?next=` value that is safe to redirect to.
 *
 * Only a same-origin absolute path, and never one starting `//` — which a
 * browser reads as a protocol-relative URL to another host, and which is the
 * whole of the open-redirect bug class. Anything else falls back to the
 * dashboard rather than being rejected, because a bad `next` is not worth an
 * error page in the middle of signing in.
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (value === undefined || value === null) return AFTER_SIGN_IN;
  if (!value.startsWith('/')) return AFTER_SIGN_IN;
  if (value.startsWith('//')) return AFTER_SIGN_IN;
  if (value.includes('\\')) return AFTER_SIGN_IN;
  return value;
}
