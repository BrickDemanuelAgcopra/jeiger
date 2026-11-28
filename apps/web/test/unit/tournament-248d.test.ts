/**
 * TASK-248d (`TRN-12`, PRD §12 q1451, q1452): the rating-file relay
 * `/api/tournaments/:id/exports/:format`. It asks only for a valid id and one of
 * the two formats, carries the session to the API's export route, names the file
 * itself, and words each refusal — the API decides who may download what.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  calls: [] as { path: string; token: string | undefined }[],
  answer: { status: 200, body: '"matchType"\r\n' },
  token: 'session-token' as string | undefined,
}));

vi.mock('@/lib/server/session', () => ({ accessToken: async () => api.token }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ...actual,
    rawApiFetch: async (request: { path: string; accessToken?: string }) => {
      api.calls.push({ path: request.path, token: request.accessToken });
      return new Response(api.answer.body, { status: api.answer.status });
    },
  };
});

const { GET } = await import('../../src/app/api/tournaments/[tournamentId]/exports/[format]/route');

const ID = '0b7c2a51-5f19-4a39-8f5e-2d6f8c1b9a10';
const call = async (tournamentId: string, format: string) =>
  GET(new Request(`http://localhost/api/tournaments/${tournamentId}/exports/${format}`), {
    params: Promise.resolve({ tournamentId, format }),
  });

describe('the rating-file relay (q1451, q1452)', () => {
  beforeEach(() => {
    api.calls.length = 0;
    api.answer = { status: 200, body: '"matchType"\r\n' };
    api.token = 'session-token';
  });

  it('relays the API’s CSV with the session, named from the id and format', async () => {
    const response = await call(ID, 'dupr');
    expect(response.status).toBe(200);
    expect(await response.text()).toBe('"matchType"\r\n');
    expect(response.headers.get('content-disposition')).toBe(
      `attachment; filename="tournament-${ID}-dupr.csv"`,
    );
    expect(api.calls).toEqual([
      { path: `/tournaments/${ID}/exports/dupr`, token: 'session-token' },
    ]);
  });

  it('asks the API nothing for an unknown format or a bad id', async () => {
    expect((await call(ID, 'utr')).status).toBe(404);
    expect((await call('nope', 'usatt')).status).toBe(404);
    expect(api.calls).toEqual([]);
  });

  it('words the API’s refusals, and a signed-out request asks nothing', async () => {
    api.answer = { status: 422, body: '{}' };
    expect(await (await call(ID, 'usatt')).text()).toContain('sport');
    api.answer = { status: 500, body: '{}' };
    expect((await call(ID, 'usatt')).status).toBe(502);
    api.token = undefined;
    api.calls.length = 0;
    expect((await call(ID, 'usatt')).status).toBe(401);
    expect(api.calls).toEqual([]);
  });
});
