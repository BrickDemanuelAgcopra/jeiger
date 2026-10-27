/**
 * `POST /api/auth/logout` (`AUTH-3`; TASK-199).
 *
 * Sign-out used to be a Server Action, posted at the page's own path, so it
 * never received the refresh cookie (path `/api/auth`) and never called
 * `/auth/logout`. These pin the route that replaced it: the token reaches the
 * API, and the session is cleared on every path — the API failing, the CSRF
 * check failing — always ending at a 303 to `/login`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  csrfOk: true,
  token: 'refresh-token' as string | undefined,
  apiFails: false,
  submitted: [] as unknown[],
  calls: [] as { path: string; method: string | undefined; body: unknown }[],
  cleared: 0,
}));

vi.mock('@/lib/server/session', () => ({
  refreshToken: async () => state.token,
  clearSession: async () => {
    state.cleared += 1;
  },
}));
vi.mock('@/lib/server/csrf', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/csrf')>('@/lib/server/csrf');
  return {
    ...actual,
    assertSameOrigin: async () => {
      if (!state.csrfOk) throw new actual.CsrfError();
    },
    assertCsrf: async (submitted: unknown) => {
      state.submitted.push(submitted);
      if (!state.csrfOk) throw new actual.CsrfError();
    },
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ...actual,
    apiFetch: async (request: { path: string; method?: string; body?: unknown }) => {
      state.calls.push({ path: request.path, method: request.method, body: request.body });
      if (state.apiFails) {
        throw new actual.ApiError(503, {
          code: 'unavailable',
          message: 'Down.',
          fieldErrors: [],
        } as never);
      }
      return {};
    },
  };
});

const { POST } = await import('@/app/api/auth/logout/route');

function signOut(): Request {
  return new Request('http://localhost:3002/api/auth/logout', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: 'csrf-token' }).toString(),
  });
}

function expectSignedOutRedirect(response: Response): void {
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe('/login');
  expect(state.cleared).toBe(1);
}

describe('POST /api/auth/logout (business)', () => {
  beforeEach(() => {
    state.csrfOk = true;
    state.token = 'refresh-token';
    state.apiFails = false;
    state.submitted = [];
    state.calls = [];
    state.cleared = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  it('revokes the family with the refresh token, clears the session and goes to /login', async () => {
    expectSignedOutRedirect(await POST(signOut()));
    expect(state.submitted).toEqual(['csrf-token']);
    expect(state.calls).toEqual([
      { path: '/auth/logout', method: 'POST', body: { refreshToken: 'refresh-token' } },
    ]);
  });

  it('still clears the session when the API fails, and logs it without the token', async () => {
    state.apiFails = true;
    expectSignedOutRedirect(await POST(signOut()));
    expect(state.calls).toHaveLength(1);
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('refresh-token');
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it('on a failed CSRF check revokes nothing but still clears the session', async () => {
    state.csrfOk = false;
    expectSignedOutRedirect(await POST(signOut()));
    expect(state.calls).toEqual([]);
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it('with no refresh cookie skips the API and still clears the session', async () => {
    state.token = undefined;
    expectSignedOutRedirect(await POST(signOut()));
    expect(state.calls).toEqual([]);
  });
});
