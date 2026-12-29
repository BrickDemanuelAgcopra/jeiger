/**
 * Which paths need a session and which do not — the one list `proxy.ts` and
 * every page agree on.
 *
 * It is data rather than a chain of `if`s in the proxy because "is this route
 * public?" is asked in two places (the redirect at the edge, and the layout
 * that decides whether to render a signed-in header) and two answers that can
 * drift is how a page ends up reachable without a session.
 *
 * **This module has no imports and no side effects.** `proxy.ts` runs on every
 * request, and a route table that pulled in the env parser or a UI component
 * would put both on that path.
 */

/** Paths that render for a signed-out visitor. Prefix match on a path segment. */
const PUBLIC_PREFIXES: readonly string[] = [
  '/login',
  '/register',
  '/verify-email',
  /*
   * A business submission's contact-address link (feature map §8 "email
   * verify"). The address may be a front desk with no JEIGER account, and the
   * token is the whole credential, so a sign-in wall would make every listing
   * unapprovable (found on prod, 2026-11-22: the page did not exist at all).
   */
  '/businesses/verify',
  '/password',
  '/mfa',
  // The masonry home feed is the landing page for signed-out visitors — the
  // same reason `/flags/evaluate` is `@Public()` on the API.
  '/',
  /*
   * The directory, and it is public for the same reason its API routes are.
   *
   * `SearchController`: "A directory that could not be searched logged-out
   * would not be a directory"; `BusinessesController`: "Everything here is
   * `@Public()`, because a business listing is a directory". These are also the
   * pages a search engine crawls, and a redirect to `/login` would make JEIGER
   * invisible to every crawler.
   */
  '/search',
  '/biz',
  /*
   * A waitlist status link (`RST-1`, P81b).
   *
   * **The exact path, not `/waitlist`**, which is deliberate: `/waitlist/:id`
   * is an account's own place in line and needs a session, while
   * `/waitlist/status?t=` is for somebody a host added at the door who has no
   * JEIGER account at all. The token in the query is the whole credential, so
   * the page reads it without a session exactly as `/i/:eventId` does — and
   * the narrower prefix is what keeps the signed-in page from becoming public
   * with it.
   */
  '/waitlist/status',
  /*
   * A restaurant's booking link (`RST-1`, P81b): a short code a restaurant
   * posts on its website or its map listing. It resolves to a Reserve page,
   * and demanding an account before showing somebody where they are going
   * would be a sign-in wall on a link the restaurant published.
   */
  '/book',
  /*
   * Groups (P51), public for the same reason: `GET /groups/:idOrSlug` and its
   * sections are `@Public()`, and the API decides what a visitor may see of a
   * private group. Joining and posting need a session, which the forms ask for.
   */
  '/groups',
  /*
   * The Talk forum (P88e · `SOC-4`), public for the same reason: every
   * `/forum` read is `@Public()` and a board is what a forum is read for.
   * `/talk/new` is under it on purpose — a signed-out reader lands on the
   * composer page and is told what signing in is for, rather than being
   * bounced to `/login` from a link the board drew. Every write is a Server
   * Action that asks for the session itself.
   */
  '/talk',
  /*
   * A shared collection's link (`COL-1`).
   *
   * Separate from `/collections`, which needs a session: `/c/:shareSlug` is the
   * link somebody was *given*, and a share link that demanded an account before
   * showing anything would not be a share link. The API says the same —
   * `GET /collections/shared/:shareSlug` is `@Public()`.
   */
  '/c',
  /*
   * The four links the API emails (`AUTH_LINK_PATHS`), and they have to be
   * public for the same reason `/login` is: three of them are clicked by
   * somebody who is not signed in, and one — the change-of-address
   * confirmation — is clicked by somebody whose session is about to end.
   *
   * `/account/restore` is the strongest case: a deleted account **cannot**
   * authenticate, which is what the status is for, so a redirect to `/login`
   * would make the 28-day window unreachable by the person it is for.
   */
  '/auth/verify-email',
  /*
   * Where Google, Apple or Facebook sends the browser back after consent
   * (`AUTH-1`). The visitor is signing in, so by definition has no session.
   */
  '/auth/oauth',
  '/auth/reset-password',
  '/account/restore',
  '/account/email',
  /*
   * An invitation and a Play link (P53, P56). Both are placeholders today and
   * both are claimed by the universal-link association, so both have to answer
   * for a visitor who followed a link from an email or a message — which is the
   * only way either is ever reached.
   */
  '/i',
  '/play',
  /*
   * A Share Date link (P69, P72 · `DATE-6`). The page reads the date **without
   * a session** — the link is the identity — and the person it is sent to is a
   * trusted contact who by design need not have an account. P75's journey
   * found this prefix missing: every contact was sent to sign in instead.
   */
  '/share',
  /*
   * A guest experience survey (P85f · `REV-3`). `/survey?t=` is opened from a
   * text message by whoever ate the meal, who is very often **not** the
   * account that booked the table — a party of four has one reservation and
   * four opinions. So unlike an invitation there is no signed-in twin to fall
   * back to, and a redirect to `/login` would send the survey to the wrong
   * person. `/survey/thanks` is under the same prefix and carries no token.
   */
  '/survey',
  /*
   * A pay link (P77 · `CS-8`). The page reads the share **without a session** —
   * the mailed token is the identity — because a participant invited by
   * address has no account to sign in with. Deliberately not claimed by the
   * universal-link association: a phone opens it in the browser, where Stripe
   * Elements runs (PRD §12 q488).
   */
  '/pay',
  /*
   * CMS pages and legal documents (P90b · `CMS-1`). Landing pages, help and
   * the FAQ are what a visitor reads before deciding to register, and a policy
   * that could only be read after signing in would not be much of one. Every
   * `/cms/*` read on the API is `@Public()` for the same reason.
   */
  '/p',
  '/legal',
  // How to reach JEIGER for help (owner, 2026-11-01): read before any sign-in.
  '/support',
  // TASK-252 (q1480): where a merchant starts, read before any account exists.
  '/for-business',
  /*
   * The plan screen (TASK-094a · `PLAN-1`). A price list is read before
   * deciding to register, and `GET /plans` is `@Public()` for that reason; the
   * checkout on it asks for a session itself.
   */
  '/plans',
  /*
   * An affiliate link (TASK-106p · `MON-4`). `/a/:code` records the click and
   * moves the visitor to a public product or listing, and `/a?link=` is the
   * sentence for a link that cannot be followed. A partner's link is followed
   * by somebody who is usually signed out — the click is kept in an
   * `HttpOnly` cookie until they sign in (ADR-164 §3) — so a sign-in wall
   * here would break every link.
   */
  '/a',
  /*
   * TASK-176 · a shared greeting card (`/c?t=`): its recipient usually has no
   * account, and the page reads the card with no session (PRD §12 q1285).
   */
  '/c',
];

/**
 * Public paths that a prefix cannot describe (P52).
 *
 * An event page is public for the reason a group page is — `GET /events/:id` is
 * `@Public()` and the API decides what each viewer may see — but `/events` (My
 * events), `/events/new`, `/events/calendar` and `/events/:id/edit` are an
 * account's own and must not be. So the event page is one exact shape: an id
 * segment, and nothing after it.
 */
const PUBLIC_PATTERNS: readonly RegExp[] = [
  /^\/events\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
  /*
   * TASK-174 · an emailed Meetup invitation's link: it keeps the token as the
   * page's guest pass and sends the visitor to the event page. Somebody with
   * no account follows it, so a sign-in wall would break every invitation.
   */
  /^\/events\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/rsvp$/iu,
  /*
   * TASK-094a · the two paths `adDestinationOf` names that this app answers
   * with a redirect to the listing (`/businesses/:id` → `/biz/:id`,
   * `/products/:id` → its listing's products tab). Both land on public pages,
   * so a sponsored unit's link works for a visitor who is not signed in.
   */
  /^\/(businesses|products)\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
  /*
   * TASK-244e · `TRN-9`: a tournament page opens in a browser with no install
   * and no account — `GET /tournaments/:id` and its draw are `@Public()`. The
   * list (`/tournaments`), `/tournaments/new` and the organizer's `/manage` are
   * an account's own, so it is one exact shape, like the event page.
   *
   * TASK-244i: the list itself (`/tournaments`, exact) gains "Open tournaments",
   * which a visitor reads too, and an emailed partner invitation's link
   * (`/tournaments/:id/join`) is followed by somebody who may have no account —
   * the page asks them to sign in, and the claim itself needs a session.
   * `/tournaments/new` and `/manage` stay an account's own.
   */
  /*
   * TASK-336 · a brand's public page and store locator: an organization's
   * live locations, each a link to a listing that is itself public.
   */
  /^\/brands\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu,
  /^\/tournaments(\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\/join)?)?$/iu,
];

/** Paths that are never redirected, whatever the session says. */
const UNGUARDED_PREFIXES: readonly string[] = [
  '/api',
  '/.well-known',
  '/_next',
  '/favicon.ico',
  '/icon',
  '/apple-icon.png',
  '/robots.txt',
  '/sitemap.xml',
];

/** Where a signed-in visitor is sent if they ask for an auth page. */
export const AFTER_SIGN_IN = '/';

/** Where somebody lands once their address is confirmed (TASK-306): their own profile. */
export const AFTER_VERIFY = '/profile';

/** Where a signed-out visitor is sent, with `?next=` so they land where they meant to. */
export const SIGN_IN_PATH = '/login';

/** The query parameter carrying the path to return to after signing in. */
export const RETURN_TO_PARAM = 'next';

export function isUnguarded(pathname: string): boolean {
  return UNGUARDED_PREFIXES.some((prefix) => pathname.startsWith(prefix));
}

/** True for a path a signed-out visitor may see. */
export function isPublicPath(pathname: string): boolean {
  if (pathname === '/') return true;
  if (PUBLIC_PATTERNS.some((pattern) => pattern.test(pathname))) return true;
  return PUBLIC_PREFIXES.some((prefix) => prefix !== '/' && isUnder(pathname, prefix));
}

/** True for an auth page, which a signed-in visitor has no use for. */
export function isAuthPath(pathname: string): boolean {
  return (
    isUnder(pathname, '/login') ||
    isUnder(pathname, '/register') ||
    isUnder(pathname, '/password') ||
    isUnder(pathname, '/mfa')
  );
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
 * whole of the open-redirect bug class. Anything else falls back to the home
 * feed rather than being rejected, because a bad `next` is not worth an error
 * page in the middle of signing in.
 */
export function safeReturnTo(value: string | null | undefined): string {
  if (value === undefined || value === null) return AFTER_SIGN_IN;
  if (!value.startsWith('/')) return AFTER_SIGN_IN;
  if (value.startsWith('//')) return AFTER_SIGN_IN;
  if (value.includes('\\')) return AFTER_SIGN_IN;
  return value;
}
