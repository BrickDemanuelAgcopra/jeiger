/**
 * The web's experiment arms (TASK-105c · `FLAG-1`; ADR-160).
 *
 * - Each surface's rendering table holds exactly the catalogue's variants, and
 *   a `null` or unknown arm renders the control — so a variant added to
 *   `EXPERIMENT_SURFACES` without a rendering here cannot ship silently, and a
 *   string from a newer API never draws something invented.
 * - An arm never widens its flag: Suggest a Date is never offered with the
 *   flag off, whatever the arm says.
 * - `myArmOf` reads `GET /experiments/assignments?platform=web` with the
 *   session and parses it; every failure is `null` for every surface.
 * - The exposure BFF refuses a cross-site post and an uncatalogued surface
 *   before the API sees anything, sends **no arm** (only the platform), and
 *   mirrors the API's answer.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EXPERIMENT_SURFACES, experimentControl, type ExperimentSurface } from '@jeiger/contracts';

const csrf = vi.hoisted(() => ({ ok: true }));
const session = vi.hoisted(() => ({ token: 'session-token' as string | undefined }));
const api = vi.hoisted(() => ({
  fetch: vi.fn(),
  raw: [] as { path: string; method: string | undefined; body: unknown; token: unknown }[],
  answer: { status: 200, body: {} as unknown },
}));

vi.mock('@/lib/server/session', () => ({ accessToken: async () => session.token }));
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
vi.mock('@/lib/server/bff', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/bff')>('@/lib/server/bff');
  return { ...actual, forwardedFromHeaders: async () => ({}) };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return {
    ...actual,
    apiFetch: (...args: unknown[]) => api.fetch(...args),
    rawApiFetch: async (request: {
      path: string;
      method?: string;
      body?: unknown;
      accessToken?: string;
    }) => {
      api.raw.push({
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

const { LIKED_YOU_LAYOUTS, SUGGEST_A_DATE_OFFERED, likedYouLayoutOf, suggestADateOffered } =
  await import('@/lib/experiment-arms');
const { myArmOf } = await import('@/lib/server/experiments');
const exposures = await import('@/app/api/experiments/[surface]/exposures/route');

const variantsOf = (surface: ExperimentSurface): readonly string[] =>
  EXPERIMENT_SURFACES.find((definition) => definition.key === surface)?.variants ?? [];

describe('arm tables', () => {
  it.each([
    ['liked_you_layout', LIKED_YOU_LAYOUTS],
    ['suggest_a_date', SUGGEST_A_DATE_OFFERED],
  ] as const)('%s renders exactly the catalogue’s variants, each differently', (surface, table) => {
    expect(Object.keys(table).toSorted()).toEqual([...variantsOf(surface)].toSorted());
    expect(new Set(Object.values(table)).size).toBe(variantsOf(surface).length);
  });

  it('Liked You: list for the list arm, the control otherwise', () => {
    expect(experimentControl('liked_you_layout')).toBe('grid');
    expect(likedYouLayoutOf('list')).toBe('list');
    expect(likedYouLayoutOf('grid')).toBe('grid');
    expect(likedYouLayoutOf(null)).toBe('grid');
    expect(likedYouLayoutOf('carousel')).toBe('grid');
    expect(likedYouLayoutOf('toString')).toBe('grid');
  });

  it('Suggest a Date: held back by the hidden arm, never widened past the flag', () => {
    expect(suggestADateOffered(true, null)).toBe(true);
    expect(suggestADateOffered(true, 'shown')).toBe(true);
    expect(suggestADateOffered(true, 'hidden')).toBe(false);
    expect(suggestADateOffered(true, 'something-new')).toBe(true);
    for (const arm of [null, 'shown', 'hidden', 'something-new']) {
      expect(suggestADateOffered(false, arm)).toBe(false);
    }
  });
});

describe('myArmOf', () => {
  beforeEach(() => {
    api.fetch.mockReset();
    session.token = 'session-token';
  });

  it('reads the caller’s arms with the session and the web platform', async () => {
    api.fetch.mockResolvedValueOnce({
      assignments: { bee_pilot: 'bee', suggest_a_date: null, liked_you_layout: 'list' },
    });
    expect(await myArmOf('liked_you_layout')).toBe('list');
    expect(api.fetch).toHaveBeenCalledWith(
      expect.objectContaining({
        path: '/experiments/assignments?platform=web',
        accessToken: 'session-token',
      }),
    );
  });

  it('answers null for every surface when the API fails or answers another shape', async () => {
    api.fetch.mockRejectedValueOnce(new Error('down'));
    expect(await myArmOf('liked_you_layout')).toBeNull();
    api.fetch.mockResolvedValueOnce({ assignments: { liked_you_layout: 'list' }, extra: true });
    expect(await myArmOf('liked_you_layout')).toBeNull();
  });

  it('asks nothing without a session', async () => {
    session.token = undefined;
    expect(await myArmOf('bee_pilot')).toBeNull();
    expect(api.fetch).not.toHaveBeenCalled();
  });
});

describe('POST /api/experiments/:surface/exposures', () => {
  const post = (): Request =>
    new Request('http://localhost:3000/api/experiments/liked_you_layout/exposures', {
      method: 'POST',
    });
  const call = async (surface: string): Promise<Response> =>
    exposures.POST(post(), { params: Promise.resolve({ surface }) });

  beforeEach(() => {
    csrf.ok = true;
    session.token = 'session-token';
    api.raw = [];
    api.answer = { status: 200, body: { surface: 'liked_you_layout', variant: 'list' } };
  });

  it('sends the surface and the platform — never an arm — with the session', async () => {
    const response = await call('liked_you_layout');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ surface: 'liked_you_layout', variant: 'list' });
    expect(api.raw).toEqual([
      {
        path: '/experiments/liked_you_layout/exposures',
        method: 'POST',
        body: { platform: 'web' },
        token: 'session-token',
      },
    ]);
  });

  it('refuses a cross-site post before the API sees it', async () => {
    csrf.ok = false;
    expect((await call('liked_you_layout')).status).toBe(403);
    expect(api.raw).toEqual([]);
  });

  it('refuses a surface the catalogue does not list', async () => {
    expect((await call('pricing_page')).status).toBe(400);
    expect(api.raw).toEqual([]);
  });

  it('refuses without a session, and mirrors an API refusal with its status', async () => {
    session.token = undefined;
    expect((await call('suggest_a_date')).status).toBe(401);
    expect(api.raw).toEqual([]);

    session.token = 'session-token';
    api.answer = { status: 401, body: { code: 'unauthenticated', message: 'No.' } };
    expect((await call('suggest_a_date')).status).toBe(401);
  });

  it('does not pass on an answer it cannot parse', async () => {
    api.answer = { status: 200, body: { surface: 'liked_you_layout', variant: 'list', why: 'x' } };
    expect((await call('liked_you_layout')).status).toBe(502);
  });
});
