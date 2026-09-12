/**
 * The hidden CSRF field every form in this console carries.
 *
 * A Server Component, because the token is read from the request — `proxy.ts`
 * mirrors the value it minted onto the request headers, so a first visit
 * renders a usable field without waiting for the browser to send the cookie
 * back on a later request.
 *
 * It is a component rather than a line of JSX repeated in every form for the
 * usual reason: twelve copies of a security control is how the thirteenth form
 * ships without one. `assertCsrf` refuses a submission whose field is missing,
 * so the failure is loud — but it is a failure the operator sees rather than
 * one review catches.
 */

import { CSRF_FIELD } from '@/lib/csrf-field';
import { csrfToken } from '@/lib/server/csrf';

export async function CsrfField(): Promise<React.JSX.Element> {
  return <input type="hidden" name={CSRF_FIELD} value={await csrfToken()} />;
}
