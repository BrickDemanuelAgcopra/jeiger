/**
 * `POST /api/auth/logout` (`AUTH-3`; TASK-199).
 *
 * The Sign out button used to post to a Server Action at the page's own path,
 * which never received `jg_rt` (path `/api/auth`) and so never called
 * `/auth/logout`. It now posts a native form here. These pin both modes: the
 * button's form post ends at a 303 to `/login`, a script's call keeps its 204
 * (and its 403 on a failed CSRF check), and the session is cleared on every
 * path — the API failing and the CSRF check failing included.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  csrfOk: true,
  token: 'refresh-token' as string | undefined,
  apiStatus: 200 as number | 'unreachable',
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
    assertCsrfRequest: async () => {
      if (!state.csrfOk) throw new actual.CsrfError();
    },
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ...actual,
    rawApiFetch: async (request: { path: string; method?: string; body?: unknown }) => {
      state.calls.push({ path: request.path, method: request.method, body: request.body });
      if (state.apiStatus === 'unreachable') throw new TypeError('fetch failed');
      return new Response('{}', { status: state.apiStatus });
    },
  };
});

const { POST } = await import('@/app/api/auth/logout/route');

function formPost(): Request {
  return new Request('http://localhost:3000/api/auth/logout', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: 'csrf-token' }).toString(),
  });
}

function scriptPost(): Request {
  return new Request('http://localhost:3000/api/auth/logout', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-jeiger-csrf': 'csrf-token' },
    body: '{}',
  });
}

const REVOKE = { path: '/auth/logout', method: 'POST', body: { refreshToken: 'refresh-token' } };

describe('POST /api/auth/logout (web)', () => {
  beforeEach(() => {
    state.csrfOk = true;
    state.token = 'refresh-token';
    state.apiStatus = 200;
    state.submitted = [];
    state.calls = [];
    state.cleared = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  describe('the Sign out button’s form post', () => {
    it('revokes the family with the refresh token, clears the session and goes to /login', async () => {
      const response = await POST(formPost());
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/login');
      expect(state.submitted).toEqual(['csrf-token']);
      expect(state.calls).toEqual([REVOKE]);
      expect(state.cleared).toBe(1);
    });

    it.each([503, 'unreachable'] as const)(
      'still clears the session when the API answers %s, and logs it without the token',
      async (status) => {
        state.apiStatus = status;
        const response = await POST(formPost());
        expect(response.status).toBe(303);
        expect(state.cleared).toBe(1);
        expect(console.warn).toHaveBeenCalledOnce();
        expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('refresh-token');
      },
    );

    it('on a failed CSRF check revokes nothing but still clears the session', async () => {
      state.csrfOk = false;
      const response = await POST(formPost());
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/login');
      expect(state.calls).toEqual([]);
      expect(state.cleared).toBe(1);
      expect(console.warn).toHaveBeenCalledOnce();
    });
  });

  describe('a script’s call', () => {
    it('keeps its 204', async () => {
      const response = await POST(scriptPost());
      expect(response.status).toBe(204);
      expect(state.calls).toEqual([REVOKE]);
      expect(state.cleared).toBe(1);
    });

    it('keeps its 403 on a failed CSRF check, and the session is still cleared', async () => {
      state.csrfOk = false;
      const response = await POST(scriptPost());
      expect(response.status).toBe(403);
      expect((await response.json()).code).toBe('forbidden');
      expect(state.calls).toEqual([]);
      expect(state.cleared).toBe(1);
    });
  });
});
