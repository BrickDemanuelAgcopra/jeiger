import 'server-only';

/**
 * Spending a refresh token: **the only function in this app that does**
 * (`ADR-017`: a session is a reuse-detected family, so a refresh token
 * presented twice revokes the whole family and signs the real person out).
 *
 * Two route handlers call it, and both live under `Path=/api/auth`, the only
 * path the refresh cookie is sent to:
 *
 *  - `POST /api/auth/refresh`, the silent rotation the page asks for;
 *  - `GET /api/auth/canva/resume` (TASK-234), when somebody comes back from
 *    Canva after their access token ran out while they were there.
 *
 * A refusal clears the session: the credential is spent, revoked or expired,
 * and leaving it would keep retrying something that can never work.
 */

import { AuthSessionResponseSchema, type AuthSessionResponse } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import type { ForwardedHeaders } from '@/lib/server/api-client';
import { clearSession, refreshToken, writeSession, type Viewer } from '@/lib/server/session';

export type Rotation =
  | { readonly ok: true; readonly session: AuthSessionResponse; readonly viewer: Viewer }
  | { readonly ok: false; readonly error: unknown };

/** Rotate the session in the cookies. `ok: false` with no error means there was nothing to rotate. */
export async function rotateSession(forward: ForwardedHeaders): Promise<Rotation> {
  const token = await refreshToken();
  if (token === undefined) {
    await clearSession();
    return { ok: false, error: undefined };
  }
  let session: AuthSessionResponse;
  try {
    session = AuthSessionResponseSchema.parse(
      await apiFetch<unknown>({
        method: 'POST',
        path: '/auth/refresh',
        body: { refreshToken: token },
        forward,
      }),
    );
  } catch (error) {
    await clearSession();
    return { ok: false, error };
  }
  return { ok: true, session, viewer: await writeSession(session) };
}
