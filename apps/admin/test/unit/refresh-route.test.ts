/**
 * `POST /api/auth/refresh` (`AUTH-3`; TASK-199b).
 *
 * The console had no refresh, so a session ended with its first access token
 * (15 minutes). These pin the route that keeps it alive, as on the dashboard,
 * and the one addition: during an impersonation it refuses with a 409 and
 * spends nothing, because a rotation would put the operator back without
 * `DELETE /me/impersonation`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  originOk: true,
  impersonating: false,
  token: 'refresh-token' as string | undefined,
  answer: undefined as unknown,
  failWith: undefined as number | undefined,
  calls: [] as { path: string; body: unknown }[],
  written: [] as unknown[],
  cleared: 0,
}));

vi.mock('@/lib/server/session', () => ({
  refreshToken: async () => state.token,
  isImpersonating: async () => state.impersonating,
  writeSession: async (session: unknown) => {
    state.written.push(session);
  },
  clearSession: async () => {
    state.cleared += 1;
  },
}));
vi.mock('@/lib/server/csrf', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/csrf')>('@/lib/server/csrf');
  return {
    ...actual,
    assertSameOrigin: async () => {
      if (!state.originOk) throw new actual.CsrfError();
    },
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ...actual,
    apiFetch: async (request: { path: string; body?: unknown }) => {
      state.calls.push({ path: request.path, body: request.body });
      if (state.failWith !== undefined) {
        throw new actual.ApiError(state.failWith, {
          code: state.failWith === 401 ? 'unauthenticated' : 'internal_error',
          message: 'No.',
          fieldErrors: [],
        } as never);
      }
      return state.answer;
    },
  };
});

const { POST } = await import('@/app/api/auth/refresh/route');
const { IMPERSONATING_STATUS, isRefusalStatus } = await import('@/lib/refresh-status');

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
    accessToken: 'access',
    accessTokenExpiresAt: '2026-10-27T03:15:00.000Z',
    refreshToken: 'next-refresh',
    refreshTokenExpiresAt: '2026-11-26T03:00:00.000Z',
    sessionId: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f',
  },
};

function refresh(): Request {
  return new Request('http://localhost:3003/api/auth/refresh', { method: 'POST' });
}

describe('POST /api/auth/refresh (admin)', () => {
  beforeEach(() => {
    state.originOk = true;
    state.impersonating = false;
    state.token = 'refresh-token';
    state.answer = SESSION;
    state.failWith = undefined;
    state.calls = [];
    state.written = [];
    state.cleared = 0;
  });

  it('rotates with the refresh cookie and writes the new session', async () => {
    const response = await POST(refresh());

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ expiresAt: SESSION.tokens.accessTokenExpiresAt });
    expect(state.calls).toEqual([
      { path: '/auth/refresh', body: { refreshToken: 'refresh-token' } },
    ]);
    expect(state.written).toHaveLength(1);
    expect(state.cleared).toBe(0);
  });

  it('refuses with a 409 during an impersonation, and spends and clears nothing', async () => {
    state.impersonating = true;
    const response = await POST(refresh());

    expect(response.status).toBe(IMPERSONATING_STATUS);
    expect(state.calls).toEqual([]);
    expect(state.written).toEqual([]);
    expect(state.cleared).toBe(0);
  });

  it('answers 401 and clears the session when there is no refresh cookie', async () => {
    state.token = undefined;
    const response = await POST(refresh());

    expect(response.status).toBe(401);
    expect(state.calls).toEqual([]);
    expect(state.cleared).toBe(1);
  });

  it('clears the session when the API refuses the token', async () => {
    state.failWith = 401;
    const response = await POST(refresh());

    expect(response.status).toBe(401);
    expect(state.written).toEqual([]);
    expect(state.cleared).toBe(1);
  });

  it('keeps the session through an outage, so the refresher can try again', async () => {
    state.failWith = 503;
    const response = await POST(refresh());

    expect(response.status).toBe(503);
    expect(state.cleared).toBe(0);
  });

  it('refuses a cross-origin call without spending the token', async () => {
    state.originOk = false;
    const response = await POST(refresh());

    expect(response.status).toBe(403);
    expect(state.calls).toEqual([]);
  });

  it('counts a 4xx as a refusal, but not 408, 429 or a 5xx', () => {
    expect([400, 401, 403, 404].map(isRefusalStatus)).toEqual([true, true, true, true]);
    expect([408, 429, 500, 502, 503].map(isRefusalStatus)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});
