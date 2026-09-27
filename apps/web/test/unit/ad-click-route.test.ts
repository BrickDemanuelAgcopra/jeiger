// @vitest-environment node
/**
 * `POST /api/ads/clicks` — the sponsored unit's click beacon (TASK-094a ·
 * `ADS-1`).
 *
 * The three collaborators a Next request store would supply — the same-origin
 * check, the session and the API client — are replaced; the route's own rules
 * are what is tested: a cross-site post is refused, only the contracts'
 * `{ impressionId }` shape is forwarded, the edge headers and the platform go
 * with it, and the session's token is attached when there is one.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  sameOrigin: true,
  token: undefined as string | undefined,
  calls: [] as Record<string, unknown>[],
  answer: 200,
}));

vi.mock('@/lib/server/csrf', () => {
  class CsrfError extends Error {}
  return {
    CsrfError,
    assertSameOrigin: async () => {
      if (!state.sameOrigin) throw new CsrfError('cross-site');
    },
  };
});
vi.mock('@/lib/server/session', () => ({ accessToken: async () => state.token }));
vi.mock('@/lib/server/api-client', () => ({
  rawApiFetch: async (request: Record<string, unknown>) => {
    state.calls.push(request);
    return new Response(null, { status: state.answer });
  },
}));

const { POST } = await import('@/app/api/ads/clicks/route');

const IMPRESSION = 'AbCdEfGhIjKlMnOpQrStUv';

function beacon(body: string, headers: Record<string, string> = {}): Request {
  return new Request('https://jeiger.test/api/ads/clicks', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body,
  });
}

beforeEach(() => {
  state.sameOrigin = true;
  state.token = undefined;
  state.calls = [];
  state.answer = 200;
});

describe('POST /api/ads/clicks', () => {
  it('forwards the impression with the edge headers and the platform', async () => {
    const response = await POST(
      beacon(JSON.stringify({ impressionId: IMPRESSION }), { 'cf-ipcountry': 'GB' }),
    );

    expect(response.status).toBe(202);
    expect(state.calls).toHaveLength(1);
    expect(state.calls[0]).toMatchObject({
      method: 'POST',
      path: '/ads/clicks',
      body: { impressionId: IMPRESSION },
      platform: 'web',
    });
    expect(state.calls[0]?.['forward']).toBeDefined();
    expect(state.calls[0]).not.toHaveProperty('accessToken');
  });

  it('attaches the session when the visitor is signed in', async () => {
    state.token = 'access-token';
    await POST(beacon(JSON.stringify({ impressionId: IMPRESSION })));
    expect(state.calls[0]).toMatchObject({ accessToken: 'access-token' });
  });

  it('refuses a post from another site, and forwards nothing', async () => {
    state.sameOrigin = false;
    const response = await POST(beacon(JSON.stringify({ impressionId: IMPRESSION })));
    expect(response.status).toBe(403);
    expect(state.calls).toHaveLength(0);
  });

  it.each([
    ['an empty body', ''],
    ['not JSON', 'impression'],
    ['a malformed impression', JSON.stringify({ impressionId: 'short' })],
    ['an extra field', JSON.stringify({ impressionId: IMPRESSION, userId: 'x' })],
    ['an oversized body', JSON.stringify({ impressionId: IMPRESSION, pad: 'x'.repeat(400) })],
  ])('answers 400 to %s without calling the API', async (_label, body) => {
    const response = await POST(beacon(body));
    expect(response.status).toBe(400);
    expect(state.calls).toHaveLength(0);
  });

  it('passes the API’s refusal through as a bare status', async () => {
    state.answer = 429;
    const response = await POST(beacon(JSON.stringify({ impressionId: IMPRESSION })));
    expect(response.status).toBe(429);
    expect(await response.text()).toBe('');
  });
});
