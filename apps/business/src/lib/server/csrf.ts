import 'server-only';

/**
 * CSRF for cookie-authenticated mutations (CLAUDE.md, Frontend) — the request
 * half.
 *
 * ## Why anything, when `SameSite=Lax` is already set
 *
 * `Lax` withholds the session cookie on cross-site *subrequests*, which covers
 * the classic form-post attack — but it sends it on a cross-site **top-level
 * navigation**, which is exactly what a `<form method="post">` in an attacker's
 * page becomes when it targets the top frame. Next's Server Actions check the
 * `Origin` against the `Host`, which handles the Action case; a BFF route
 * handler has no such check, and this app has several. So: a signed
 * double-submit token, verified in both.
 *
 * The stakes are higher here than on the consumer surface. A CSRF landed
 * against a signed-in Super Admin is a flag toggled, a config row rewritten or
 * an account banned — each of which the API would faithfully audit as that
 * operator's own deliberate act.
 *
 * ## The token is minted in `proxy.ts`, not here
 *
 * A page render **may not set a cookie** — Next raises "Cookies can only be
 * modified in a Server Action or Route Handler" — so the proxy mints one when a
 * request arrives without a valid one, sets it on the response, and mirrors the
 * value onto the request headers so this render can see it. Minting here makes
 * every page throw into its error boundary instead; P28 found that in
 * `apps/web`, and this app inherits the shape rather than the lesson.
 *
 * The cryptography both halves share is in `lib/security/csrf-token.ts`, which
 * imports nothing from Next and therefore runs in the proxy too.
 *
 * ## The cookie is deliberately readable by script
 *
 * That is what "double submit" means: the page reads the cookie and echoes it
 * in a header or a hidden field, and the server checks the two match. It is not
 * a credential — it grants nothing on its own, and an attacker on another
 * origin cannot read it because of the same-origin policy.
 */

import { cookies, headers } from 'next/headers';

import { CSRF_COOKIE, CSRF_FIELD, CSRF_HEADER } from '@/lib/csrf-field';
import { csrfMatches } from '@/lib/security/csrf-token';
import { serverEnv } from '@/lib/server/env';

export { CSRF_COOKIE, CSRF_FIELD, CSRF_HEADER };

export class CsrfError extends Error {
  constructor(message = 'This request could not be verified. Please reload and try again.') {
    super(message);
    this.name = 'CsrfError';
  }
}

/**
 * The token for this request, for a form to render as a hidden field.
 *
 * **Read-only.** The header is preferred over the cookie jar because the jar a
 * page sees reflects the *incoming* request: on a first visit the cookie is
 * being set in the response and is not in it yet, so reading only the jar would
 * render an empty field and the form's first submit would be refused.
 */
export async function csrfToken(): Promise<string> {
  const [headerList, store] = await Promise.all([headers(), cookies()]);

  return headerList.get(CSRF_HEADER) ?? store.get(CSRF_COOKIE)?.value ?? '';
}

/**
 * Verify a Server Action submission.
 *
 * Reads the cookie itself rather than taking it as an argument, so a call site
 * cannot accidentally compare a value to itself.
 *
 * @throws CsrfError when the field is absent, malformed, unsigned, or does not
 * match the cookie.
 */
export async function assertCsrf(submitted: FormDataEntryValue | string | null): Promise<void> {
  const value = typeof submitted === 'string' ? submitted : null;
  const store = await cookies();

  if (!csrfMatches(value, store.get(CSRF_COOKIE)?.value, serverEnv().CSRF_SECRET)) {
    throw new CsrfError();
  }
}

/**
 * Verify a BFF route-handler request.
 *
 * Takes the `Request` because a route handler has one, and reads the token from
 * the header rather than the body — a route handler's body may be a stream that
 * is consumed once, and a CSRF check that ate it would break the handler.
 */
export async function assertCsrfRequest(request: Request): Promise<void> {
  const store = await cookies();

  if (
    !csrfMatches(
      request.headers.get(CSRF_HEADER),
      store.get(CSRF_COOKIE)?.value,
      serverEnv().CSRF_SECRET,
    )
  ) {
    throw new CsrfError();
  }
}

/**
 * The `Origin` check, as a second independent gate.
 *
 * Belt and braces with the token: the token catches a request from a page that
 * could not read the cookie, and this catches one that somehow could. A missing
 * `Origin` is allowed because same-origin `GET` navigations omit it — this is
 * only ever called on a mutation, where browsers do send it.
 */
export async function assertSameOrigin(): Promise<void> {
  const headerList = await headers();
  const origin = headerList.get('origin');
  if (origin === null) return;

  const expected = serverEnv().NEXT_PUBLIC_SITE_URL;
  try {
    if (new URL(origin).origin !== new URL(expected).origin) throw new CsrfError();
  } catch (error) {
    if (error instanceof CsrfError) throw error;
    throw new CsrfError();
  }
}
