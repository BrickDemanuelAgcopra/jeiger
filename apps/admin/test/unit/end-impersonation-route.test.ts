/**
 * `POST /api/auth/end-impersonation` (`AUTH-7`; TASK-199b).
 *
 * It replaced `endImpersonationAction`, a Server Action that never received
 * the operator's refresh cookie (`Path=/api/auth`) and so signed them out
 * instead of returning them to the console. These pin the order: the
 * impersonation is stopped with its own token, the operator's refresh token
 * rotates their session back, and anything less ends signed out.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  csrfOk: true,
  access: 'impersonation-token' as string | undefined,
  refresh: 'operator-refresh' as string | undefined,
  stopFails: false,
  refreshFails: false,
  answer: undefined as unknown,
  calls: [] as { method: string | undefined; path: string; token?: string; body?: unknown }[],
  written: [] as unknown[],
  cleared: 0,
}));

vi.mock('@/lib/server/session', () => ({
  accessToken: async () => state.access,
  clearSession: async () => {
    state.cleared += 1;
  },
  // What the real one does, against a mocked cookie: read the token, rotate, write.
  restoreOperatorSession: async (rotate: (token: string) => Promise<unknown>) => {
    if (state.refresh === undefined) return false;
    try {
      state.written.push(await rotate(state.refresh));
      return true;
    } catch {
      return false;
    }
  },
}));
vi.mock('@/lib/server/csrf', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/csrf')>('@/lib/server/csrf');
  return {
    ...actual,
    assertSameOrigin: async () => {
      if (!state.csrfOk) throw new actual.CsrfError();
    },
    assertCsrf: async () => {
      if (!state.csrfOk) throw new actual.CsrfError();
    },
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ...actual,
    apiFetch: async (request: {
      method?: string;
      path: string;
      accessToken?: string;
      body?: unknown;
    }) => {
      state.calls.push({
        method: request.method,
        path: request.path,
        ...(request.accessToken === undefined ? {} : { token: request.accessToken }),
        ...(request.body === undefined ? {} : { body: request.body }),
      });
      const stop = request.path === '/me/impersonation';
      if (stop ? state.stopFails : state.refreshFails) {
        throw new actual.ApiError(stop ? 404 : 401, {
          code: stop ? 'not_found' : 'unauthenticated',
          message: 'No.',
          fieldErrors: [],
        } as never);
      }
      return stop ? undefined : state.answer;
    },
  };
});

const { POST } = await import('@/app/api/auth/end-impersonation/route');

/** A whole `AuthSessionResponse`: the route parses it with the strict schema. */
const SESSION = {
  user: {
    id: '0b0c4d1e-7f2a-4c3b-9d8e-1f2a3b4c5d6e',
    email: null,
    phone: null,
    displayName: 'Console Operator',
    userType: 'consumer',
    status: 'active',
    emailVerified: true,
    phoneVerified: false,
    country: null,
    createdAt: '2026-10-01T00:00:00.000Z',
  },
  tokens: {
    tokenType: 'Bearer',
    accessToken: 'operator-access',
    accessTokenExpiresAt: '2026-10-27T03:15:00.000Z',
    refreshToken: 'operator-refresh-2',
    refreshTokenExpiresAt: '2026-11-26T03:00:00.000Z',
    sessionId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  },
};

function end(): Request {
  return new Request('http://localhost:3003/api/auth/end-impersonation', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ _csrf: 'csrf-token' }).toString(),
  });
}

function expectSeeOther(response: Response, location: string): void {
  expect(response.status).toBe(303);
  expect(response.headers.get('location')).toBe(location);
}

describe('POST /api/auth/end-impersonation', () => {
  beforeEach(() => {
    state.csrfOk = true;
    state.access = 'impersonation-token';
    state.refresh = 'operator-refresh';
    state.stopFails = false;
    state.refreshFails = false;
    state.answer = SESSION;
    state.calls = [];
    state.written = [];
    state.cleared = 0;
  });

  it('stops the impersonation with its own token, restores the operator and goes to /', async () => {
    expectSeeOther(await POST(end()), '/');

    expect(state.calls).toEqual([
      { method: 'DELETE', path: '/me/impersonation', token: 'impersonation-token' },
      { method: 'POST', path: '/auth/refresh', body: { refreshToken: 'operator-refresh' } },
    ]);
    expect(state.written).toEqual([SESSION]);
    expect(state.cleared).toBe(0);
  });

  it('still restores the operator when the stop answers 404', async () => {
    state.stopFails = true;
    expectSeeOther(await POST(end()), '/');
    expect(state.written).toHaveLength(1);
  });

  it('ends signed out when the operator refresh token is refused', async () => {
    state.refreshFails = true;
    expectSeeOther(await POST(end()), '/login');
    expect(state.written).toEqual([]);
    expect(state.cleared).toBe(1);
  });

  it('ends signed out when there is no operator refresh cookie', async () => {
    state.refresh = undefined;
    expectSeeOther(await POST(end()), '/login');
    expect(state.calls.map((call) => call.path)).toEqual(['/me/impersonation']);
    expect(state.cleared).toBe(1);
  });

  it('on a failed CSRF check changes nothing and goes back to the banner', async () => {
    state.csrfOk = false;
    expectSeeOther(await POST(end()), '/');
    expect(state.calls).toEqual([]);
    expect(state.cleared).toBe(0);
  });
});
