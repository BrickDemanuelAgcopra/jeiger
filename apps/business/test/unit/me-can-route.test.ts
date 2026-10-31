/**
 * `GET /api/v1/me/can` passes the dashboard's business on (ADR-176, TASK-198b),
 * and the organizer console's group or network (ADR-177, TASK-217).
 *
 * The BFF names the business a page acts on to the API, which honours it per
 * key only for a member holding the key's route permission there. Without one
 * the request is what it always was.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ paths: [] as string[] }));

vi.mock('@/lib/server/session', () => ({ accessToken: async () => 'access-token' }));
vi.mock('@/lib/server/bff', () => ({
  forwardedFrom: () => ({}),
  unguarded: async (run: () => Promise<unknown>) => run(),
}));
vi.mock('@/lib/server/api-client', () => ({
  rawApiFetch: async (request: { path: string }) => {
    state.paths.push(request.path);
    return new Response(JSON.stringify({ decisions: {} }), { status: 200 });
  },
}));

import { GET } from '@/app/api/v1/me/can/route';

const SHOP = '0f9c1d2e-3b4a-4c5d-8e6f-7a8b9c0d1e2f';

beforeEach(() => {
  state.paths.length = 0;
});

describe('GET /api/v1/me/can', () => {
  it('forwards the business the page acts on', async () => {
    await GET(new Request(`http://localhost/api/v1/me/can?keys=reservations&businessId=${SHOP}`));
    expect(state.paths).toEqual([`/me/can?keys=reservations&businessId=${SHOP}`]);
  });

  it('forwards the group or network an organizer page acts on', async () => {
    await GET(new Request(`http://localhost/api/v1/me/can?keys=sponsors&groupId=${SHOP}`));
    await GET(new Request(`http://localhost/api/v1/me/can?keys=sponsors&networkId=${SHOP}`));
    expect(state.paths).toEqual([
      `/me/can?keys=sponsors&groupId=${SHOP}`,
      `/me/can?keys=sponsors&networkId=${SHOP}`,
    ]);
  });

  it('names no business when the page gave none', async () => {
    await GET(new Request('http://localhost/api/v1/me/can?keys=reservations'));
    expect(state.paths).toEqual(['/me/can?keys=reservations']);
  });
});
