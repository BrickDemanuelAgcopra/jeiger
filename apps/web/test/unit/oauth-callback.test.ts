/**
 * Finishing a social sign-in in the web (`AUTH-1`).
 *
 * - `/auth/oauth/:provider/callback` posts the provider's `code` and `state` to
 *   the API, writes the session it answers and lands on `/` with a relative
 *   `Location`.
 * - A cancel at the provider, a missing code, an unknown provider, a refusal
 *   and a response that is not a session each land on `/login?oauth=<reason>`
 *   and write no session; the reason comes only from the closed list.
 * - The path is public: the visitor arriving there has no session yet.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const writeSession = vi.fn();

class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly envelope: { code: string; message: string; details?: Record<string, unknown> },
  ) {
    super(envelope.message);
  }
}

vi.mock('server-only', () => ({}));
vi.mock('@/lib/server/session', () => ({ writeSession }));
vi.mock('@/lib/server/api-client', () => ({ apiFetch, ApiError, CREDENTIAL_TIMEOUT_MS: 15_000 }));
vi.mock('@/lib/server/bff', () => ({ forwardedFrom: () => ({ forwardedFor: '198.51.100.4' }) }));

const { GET } = await import('@/app/(auth)/auth/oauth/[provider]/callback/route');
const { isPublicPath } = await import('@/lib/routes');
const { OAUTH_LANDINGS } = await import('@/lib/oauth-landing');

const SESSION = {
  user: {
    id: '0b6c0000-0000-4000-8000-000000000001',
    email: 'ana@example.com',
    phone: null,
    displayName: 'Ana',
    userType: 'consumer',
    status: 'active',
    emailVerified: true,
    phoneVerified: false,
    country: null,
    createdAt: '2026-11-04T12:00:00.000Z',
  },
  tokens: {
    tokenType: 'Bearer',
    accessToken: 'a',
    accessTokenExpiresAt: '2026-11-04T13:00:00.000Z',
    refreshToken: 'r',
    refreshTokenExpiresAt: '2026-12-04T12:00:00.000Z',
    sessionId: '0b6c0000-0000-4000-8000-000000000002',
  },
};

function call(provider: string, query: string): Promise<Response> {
  return GET(new Request(`http://0.0.0.0:3000/auth/oauth/${provider}/callback?${query}`), {
    params: Promise.resolve({ provider }),
  });
}

beforeEach(() => {
  apiFetch.mockReset();
  writeSession.mockReset();
});

describe('/auth/oauth/:provider/callback', () => {
  it('completes the sign-in with the code and state, and lands on the home feed', async () => {
    apiFetch.mockResolvedValue(SESSION);
    writeSession.mockImplementation(async (session: unknown) => session);

    const response = await call('google', 'code=c0de&state=st4te&scope=openid');

    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/auth/oauth/google/callback',
        body: { code: 'c0de', state: 'st4te' },
        forward: { forwardedFor: '198.51.100.4' },
      }),
    );
    expect(writeSession).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/');
  });

  it('passes on the issuer Google names, which the exchange requires (TASK-306)', async () => {
    apiFetch.mockResolvedValue(SESSION);
    writeSession.mockImplementation(async (session: unknown) => session);

    await call('google', 'state=s&iss=https%3A%2F%2Faccounts.google.com&code=c');

    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        body: { code: 'c', state: 's', iss: 'https://accounts.google.com' },
      }),
    );
  });

  it('hands a sign-in the phone app started to the app, and opens no session here', async () => {
    const done = await call('google', 'state=app.s&iss=https%3A%2F%2Fg.test&code=c%2F1&scope=x');
    expect(done.status).toBe(303);
    expect(done.headers.get('Location')).toBe(
      'jeiger://auth?code=c%2F1&state=app.s&iss=https%3A%2F%2Fg.test',
    );

    const cancelled = await call('google', 'error=access_denied&state=app.s');
    expect(cancelled.headers.get('Location')).toBe('jeiger://auth?state=app.s&error=access_denied');

    expect(apiFetch).not.toHaveBeenCalled();
    expect(writeSession).not.toHaveBeenCalled();
  });

  it.each([
    ['a cancel at the provider', 'google', 'error=access_denied&state=s', 'cancelled'],
    ['no code', 'google', 'state=s', 'failed'],
    ['no state', 'google', 'code=c', 'failed'],
    ['a provider that is not one of the three', 'github', 'code=c&state=s', 'failed'],
  ])('lands on /login for %s without asking the API', async (_name, provider, query, reason) => {
    const response = await call(provider, query);

    expect(apiFetch).not.toHaveBeenCalled();
    expect(writeSession).not.toHaveBeenCalled();
    expect(response.headers.get('location')).toBe(`/login?oauth=${reason}`);
  });

  it('carries the API refusal reason, and only a known one', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(403, {
        code: 'forbidden',
        message: 'x',
        details: { reason: 'link_requires_password' },
      }),
    );
    expect((await call('google', 'code=c&state=s')).headers.get('location')).toBe(
      '/login?oauth=link_requires_password',
    );

    apiFetch.mockRejectedValueOnce(
      new ApiError(403, { code: 'forbidden', message: 'x', details: { reason: '<script>' } }),
    );
    expect((await call('google', 'code=c&state=s')).headers.get('location')).toBe(
      '/login?oauth=failed',
    );

    apiFetch.mockRejectedValueOnce(new Error('network'));
    expect((await call('google', 'code=c&state=s')).headers.get('location')).toBe(
      '/login?oauth=failed',
    );
    expect(writeSession).not.toHaveBeenCalled();
  });

  it('writes no session from an answer that is not one', async () => {
    apiFetch.mockResolvedValue({ mfaRequired: true });

    const response = await call('google', 'code=c&state=s');

    expect(writeSession).not.toHaveBeenCalled();
    expect(response.headers.get('location')).toBe('/login?oauth=failed');
  });

  it('every landing reason is worded in both languages', async () => {
    for (const lang of ['en', 'es']) {
      const messages = (await import(`../../messages/${lang}.json`)) as {
        default: { auth: { social: { refused: Record<string, string> } } };
      };
      expect(Object.keys(messages.default.auth.social.refused).toSorted()).toEqual(
        [...OAUTH_LANDINGS].toSorted(),
      );
    }
  });

  it('is public', () => {
    expect(isPublicPath('/auth/oauth/google/callback')).toBe(true);
  });
});
