/**
 * Which paths need a session, and where a sign-in returns to.
 *
 * Read by `proxy.ts`, which runs before every render, so this module is
 * deliberately free of imports and side effects.
 *
 * ## The dashboard is scoped by URL, not by a cookie
 *
 * Every screen lives under `/b/:businessId/…`. The alternative — a "current
 * business" cookie and unscoped paths — was rejected because a bookmark, a link
 * pasted to a colleague and a browser back button all have to mean one listing.
 * A cookie makes `/products` mean different things in two tabs, which is how
 * somebody edits the wrong branch's prices.
 *
 * `/` is the picker: one membership redirects straight through, several render
 * a list, none renders the onboarding.
 */

/**
 * The self check-in kiosk (P81b · `RST-1`).
 *
 * On this origin rather than the consumer site because the people who set a
 * kiosk up are already here, and because the device token it holds is scoped
 * to a business rather than to a person.
 */
export const KIOSK_PATH = '/kiosk';

/**
 * The screen a kiosk shows a party it just added (P97c): their place in line
 * and whether the table is ready. Under `KIOSK_PATH`, so the device cookie
 * (path-scoped to `/kiosk`) reaches it and the proxy treats it as public.
 * `lang` keeps the language the guest chose; `sms` is a closed-list outcome
 * of the join ("we will text you" or "we will call your name"), which the
 * party read does not repeat.
 */
export function kioskPartyPath(
  partyId: string,
  options: { readonly lang?: string | undefined; readonly sms?: boolean } = {},
): string {
  const search = new URLSearchParams();
  if (options.lang !== undefined) search.set('lang', options.lang);
  if (options.sms !== undefined) search.set('sms', options.sms ? 'on' : 'off');
  const query = search.toString();
  return `${KIOSK_PATH}/party/${encodeURIComponent(partyId)}${query.length === 0 ? '' : `?${query}`}`;
}

/** The kiosk's front screen, in a chosen language. */
export function kioskHomePath(lang?: string): string {
  return lang === undefined ? KIOSK_PATH : `${KIOSK_PATH}?lang=${encodeURIComponent(lang)}`;
}

/**
 * Paths reachable with no session.
 *
 * `/kiosk` is here because a kiosk is a **device, not a person**: it has no
 * account, no session cookie and nothing to sign in with. Its whole
 * authentication is its device token, which `proxy.ts` knows nothing about —
 * the page itself refuses without one, and every call it makes carries the
 * token to the API, which re-asks `can('kiosk')` on the owner's plan per
 * request. Leaving it out would redirect a tablet on a counter to a sign-in
 * form nobody standing at it can complete.
 */
const PUBLIC_PREFIXES: readonly string[] = ['/login', '/signup', KIOSK_PATH];

/**
 * Paths `proxy.ts` does not touch at all.
 *
 * `api` is excluded because a BFF route sets its own headers and a redirect
 * there would break a call mid-flight — a sign-in POST answering 307 to
 * `/login` is a loop.
 */
const UNGUARDED_PREFIXES: readonly string[] = [
  '/api',
  '/_next',
  '/favicon.ico',
  '/icon',
  '/apple-icon.png',
];

/** Where a signed-in visitor lands: the business picker. */
export const AFTER_SIGN_IN = '/';

export const SIGN_IN_PATH = '/login';

/** Create a business account (`AUTH-1`, TASK-198, PRD §12 q1305). Public, like `/login`. */
export const SIGN_UP_PATH = '/signup';

/** The query parameter carrying where to come back to. */
export const RETURN_TO_PARAM = 'next';

/** Where somebody with no listing yet is sent (`BIZ-2`). */
export const ONBOARDING_PATH = '/start';

export function isUnguarded(pathname: string): boolean {
  return UNGUARDED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

export function isPublicPath(pathname: string): boolean {
  return PUBLIC_PREFIXES.some((prefix) => isUnder(pathname, prefix));
}

/** Signed in, these send you on to the picker: there is nothing to sign in or up to. */
export function isAuthPath(pathname: string): boolean {
  return isUnder(pathname, SIGN_IN_PATH) || isUnder(pathname, SIGN_UP_PATH);
}

function isUnder(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

/**
 * The root of one listing's dashboard.
 *
 * One function rather than template literals scattered through the app, so the
 * shape of the URL is stated once — and so `typedRoutes` has something to
 * check the links against.
 */
export function businessPath(businessId: string, section = ''): string {
  const suffix = section.length === 0 ? '' : `/${section.replace(/^\/+/u, '')}`;
  return `/b/${encodeURIComponent(businessId)}${suffix}`;
}

/**
 * Sanitise a `?next=` value before redirecting to it.
 *
 * An open redirect is the classic way a sign-in page becomes a phishing hop, so
 * anything that is not an obviously-internal path falls back to the picker:
 * a scheme-relative `//evil.example` is a *different origin* despite starting
 * with a slash, and a backslash is normalised to a slash by some agents.
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (value === undefined || value === null) return AFTER_SIGN_IN;
  if (!value.startsWith('/')) return AFTER_SIGN_IN;
  if (value.startsWith('//')) return AFTER_SIGN_IN;
  if (value.includes('\\')) return AFTER_SIGN_IN;
  return value;
}
