/**
 * `/auth/oauth/:provider/callback` — where Google (or Apple, or Facebook) sends
 * the browser back after consent, finished here by
 * `POST /auth/oauth/:provider/callback` with the `code` and `state` it arrived
 * with (`AUTH-1`).
 *
 * This is the path `OauthProviderRegistry` derives as the redirect URI when a
 * provider's `redirectUri` is unset (`<notification.web_base_url>/auth/oauth/
 * <provider>/callback`), so it is the address registered with the provider.
 *
 * A GET that writes, which is how every OAuth redirect works. What makes it
 * safe is the `state`: the API minted it at `start`, keeps the PKCE verifier
 * under it, and deletes it on first use, so a link planted on another site has
 * nothing to complete. The code and state are never logged or echoed — the
 * browser lands on `/` signed in, or on `/login?oauth=<reason>` with a reason
 * from a closed list.
 *
 * **A sign-in the phone app started is handed on, not finished** (TASK-306).
 * The provider only returns here, so an app's `state` carries a prefix and the
 * answer goes to the app's own link. No session is opened in this browser, and
 * the API completes the flow only for the app that holds the secret it began
 * with. The address is a constant: nothing in the query decides where this goes.
 *
 * The session goes into cookies through `writeSession`, the one function every
 * sign-in passes through (so an affiliate click is claimed here too).
 */

import { NextResponse } from 'next/server';
import {
  AuthSessionResponseSchema,
  OAUTH_APP_RETURN_URL,
  OAUTH_APP_STATE_PREFIX,
  OAUTH_PROVIDERS,
  OauthDenyReasonSchema,
} from '@jeiger/contracts';

import { ApiError, apiFetch, CREDENTIAL_TIMEOUT_MS } from '@/lib/server/api-client';
import { forwardedFrom } from '@/lib/server/bff';
import type { OauthLanding } from '@/lib/oauth-landing';
import { writeSession } from '@/lib/server/session';
import { AFTER_SIGN_IN, SIGN_IN_PATH } from '@/lib/routes';

/**
 * A relative `Location` (RFC 9110 §10.2.2): behind the standalone server
 * `request.url` carries the bind address (`0.0.0.0`), which no browser can
 * follow.
 */
function land(path: string): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: path, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  });
}

function refused(reason: OauthLanding): NextResponse {
  return land(`${SIGN_IN_PATH}?oauth=${reason}`);
}

/** The provider's answer, passed to the app: these four values and no others. */
function toApp(query: URLSearchParams): NextResponse {
  const answer = new URLSearchParams();
  for (const name of ['code', 'state', 'iss', 'error']) {
    const value = query.get(name);
    if (value !== null) answer.set(name, value);
  }
  return land(`${OAUTH_APP_RETURN_URL}?${answer.toString()}`);
}

function reasonOf(error: unknown): OauthLanding {
  if (!(error instanceof ApiError)) return 'failed';
  const parsed = OauthDenyReasonSchema.safeParse(error.envelope.details?.['reason']);
  return parsed.success ? parsed.data : 'failed';
}

export async function GET(
  request: Request,
  context: { readonly params: Promise<{ provider: string }> },
): Promise<NextResponse> {
  // Next 16: route params are async.
  const { provider } = await context.params;
  const url = new URL(request.url);

  if (!(OAUTH_PROVIDERS as readonly string[]).includes(provider)) return refused('failed');

  if (url.searchParams.get('state')?.startsWith(OAUTH_APP_STATE_PREFIX) === true) {
    return toApp(url.searchParams);
  }

  // The person pressed Cancel on the provider's consent screen.
  if (url.searchParams.get('error') !== null) return refused('cancelled');

  const code = url.searchParams.get('code');
  const state = url.searchParams.get('state');
  if (code === null || state === null) return refused('failed');
  // RFC 9207: Google names itself in the redirect, and the exchange is refused
  // without it (TASK-306). Absent for a provider that sends none.
  const iss = url.searchParams.get('iss');

  let result: unknown;
  try {
    result = await apiFetch<unknown>({
      method: 'POST',
      path: `/auth/oauth/${provider}/callback`,
      timeoutMs: CREDENTIAL_TIMEOUT_MS,
      body: { code, state, ...(iss === null ? {} : { iss }) },
      forward: forwardedFrom(request),
    });
  } catch (error) {
    return refused(reasonOf(error));
  }

  // Parsed, not cast: a response that is not a session must never write an
  // empty cookie and sign somebody in as nobody (the login route's rule).
  const parsed = AuthSessionResponseSchema.safeParse(result);
  if (!parsed.success) return refused('failed');

  await writeSession(parsed.data);
  return land(AFTER_SIGN_IN);
}
