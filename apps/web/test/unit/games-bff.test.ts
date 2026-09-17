/**
 * The three `/api/games/:gameId/*` BFF handlers (P62 · TASK-062).
 *
 * The same four things every BFF route does, asserted once each: CSRF and
 * same-origin refuse a mutation; the body is checked with the contracts
 * before the API sees it; the session token goes on the API call and the
 * browser never sees it; the API's answer is mirrored with its status.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const csrf = vi.hoisted(() => ({ ok: true }));
const api = vi.hoisted(() => ({
  calls: [] as {
    path: string;
    method: string | undefined;
    body: unknown;
    token: string | undefined;
  }[],
  answer: { status: 200, body: {} as unknown },
}));

vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'session-token' }));
vi.mock('@/lib/server/csrf', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/csrf')>('@/lib/server/csrf');
  return {
    ...actual,
    assertSameOrigin: async () => {
      if (!csrf.ok) throw new actual.CsrfError();
    },
    assertCsrfRequest: async () => {
      if (!csrf.ok) throw new actual.CsrfError();
    },
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ...actual,
    rawApiFetch: async (request: {
      path: string;
      method?: string;
      body?: unknown;
      accessToken?: string;
    }) => {
      api.calls.push({
        path: request.path,
        method: request.method,
        body: request.body,
        token: request.accessToken,
      });
      return new Response(JSON.stringify(api.answer.body), {
        status: api.answer.status,
        headers: { 'content-type': 'application/json' },
      });
    },
  };
});

const commit = await import('@/app/api/games/[gameId]/commit/route');
const reveal = await import('@/app/api/games/[gameId]/reveal/route');
const roomToken = await import('@/app/api/games/[gameId]/room-token/route');

const GAME = '0b7c3a52-7d4e-4d1c-9f7a-2d7b1c0e5a11';
const params = Promise.resolve({ gameId: GAME });

function post(body: unknown): Request {
  return new Request('http://localhost:3000/api/games/x/commit', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

describe('/api/games/:gameId', () => {
  beforeEach(() => {
    csrf.ok = true;
    api.calls = [];
    api.answer = { status: 200, body: {} };
  });

  it('commit: forwards a valid hash on the session and mirrors the answer', async () => {
    api.answer = { status: 200, body: { cycleNo: 1, bothCommitted: true } };
    const response = await commit.POST(post({ commit: 'a'.repeat(64) }), { params });
    expect(response.status).toBe(200);
    expect(await response.json()).toStrictEqual({ cycleNo: 1, bothCommitted: true });
    expect(api.calls).toStrictEqual([
      {
        path: `/games/${GAME}/commit`,
        method: 'POST',
        body: { commit: 'a'.repeat(64) },
        token: 'session-token',
      },
    ]);
    expect(response.headers.get('cache-control')).toContain('no-store');
  });

  it('commit: refuses a body that is not a digest before the API sees it', async () => {
    const response = await commit.POST(post({ commit: 'rock' }), { params });
    expect(response.status).toBe(400);
    expect(api.calls).toStrictEqual([]);
    const extra = await commit.POST(post({ commit: 'a'.repeat(64), pick: 'rock' }), { params });
    expect(extra.status).toBe(400);
  });

  it('commit: mirrors a 409 with the API’s code', async () => {
    api.answer = {
      status: 409,
      body: { code: 'already_committed', message: 'Already committed.' },
    };
    const response = await commit.POST(post({ commit: 'b'.repeat(64) }), { params });
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'already_committed' });
  });

  it('commit and reveal: refuse without CSRF', async () => {
    csrf.ok = false;
    expect((await commit.POST(post({ commit: 'a'.repeat(64) }), { params })).status).toBe(403);
    expect(
      (await reveal.POST(post({ pick: 'rock', nonce: 'c'.repeat(64) }), { params })).status,
    ).toBe(403);
    expect(api.calls).toStrictEqual([]);
  });

  it('reveal: forwards a hand and a nonce, and refuses anything else', async () => {
    api.answer = { status: 200, body: { cycleNo: 1, resolved: false } };
    const response = await reveal.POST(post({ pick: 'paper', nonce: 'c'.repeat(64) }), { params });
    expect(response.status).toBe(200);
    expect(api.calls[0]).toMatchObject({
      path: `/games/${GAME}/reveal`,
      body: { pick: 'paper', nonce: 'c'.repeat(64) },
    });
    expect(
      (await reveal.POST(post({ pick: 'lizard', nonce: 'c'.repeat(64) }), { params })).status,
    ).toBe(400);
    expect((await reveal.POST(post({ pick: 'paper', nonce: 'zz' }), { params })).status).toBe(400);
  });

  it('room-token: hands back the API’s token on the session, same-origin only', async () => {
    api.answer = {
      status: 200,
      body: { token: 'room-jwt', expiresAt: '2026-09-17T10:05:00.000Z', url: 'ws://x' },
    };
    const response = await roomToken.GET(
      new Request('http://localhost:3000/api/games/x/room-token'),
      {
        params,
      },
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ token: 'room-jwt' });
    expect(api.calls[0]).toMatchObject({
      path: `/games/${GAME}/room-token`,
      token: 'session-token',
    });

    csrf.ok = false;
    const refused = await roomToken.GET(
      new Request('http://localhost:3000/api/games/x/room-token'),
      {
        params,
      },
    );
    expect(refused.status).toBe(403);
  });
});
