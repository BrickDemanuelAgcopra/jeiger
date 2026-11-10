/**
 * Design with Canva on the web (TASK-177 · `EVT-18`; PRD §12 q1286): the
 * Meetup form's Canva actions and the OAuth callback. The callback forwards the
 * code and state with the session and holds no secret; it lands with a
 * relative 303 that carries neither, and sends no referrer. TASK-234: a
 * callback whose access token ran out at Canva resumes under `/api/auth`
 * (renewing the session), and every outcome lands on the event it started
 * from, named — connected, failed or cancelled.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const assertCsrf = vi.fn();
let token: string | undefined = 'session-token';
const redirect = vi.fn((path: string) => {
  throw new Error(`NEXT_REDIRECT ${path}`);
});

vi.mock('next/navigation', () => ({ redirect: (path: string) => redirect(path) }));
const revalidatePath = vi.fn();
vi.mock('next/cache', () => ({ revalidatePath: (path: string) => revalidatePath(path) }));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => token }));
const jar = new Map<string, string>();
const cookieSets: { name: string; value: string; options: Record<string, unknown> }[] = [];
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string, options: Record<string, unknown>) => {
      cookieSets.push({ name, value, options });
      jar.set(name, value);
    },
    delete: (spec: string | { name: string }) =>
      jar.delete(typeof spec === 'string' ? spec : spec.name),
  }),
}));
vi.mock('@/lib/server/env', () => ({
  serverEnv: () => ({ NEXT_PUBLIC_SITE_URL: 'https://jeiger.test' }),
}));
const rotateSession = vi.fn();
vi.mock('@/lib/server/session-rotation', () => ({
  rotateSession: (...args: unknown[]) => rotateSession(...args),
}));
vi.mock('@/lib/server/bff', () => ({
  forwardedFromHeaders: async () => ({}),
  forwardedFrom: () => ({}),
}));
vi.mock('@/lib/server/csrf', async () => {
  class CsrfError extends Error {}
  return {
    CSRF_FIELD: '_csrf',
    CsrfError,
    assertSameOrigin: async () => undefined,
    assertCsrf: (...args: unknown[]) => assertCsrf(...args),
  };
});
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ApiError: actual.ApiError, apiFetch: (...args: unknown[]) => apiFetch(...args) };
});

const { ApiError } = await import('@/lib/server/api-client');
const { connectCanva, importCanvaDesign, openCanvaDesign } =
  await import('@/actions/canva.actions');
const { GET } = await import('@/app/api/canva/callback/route');
const { GET: RESUME } = await import('@/app/api/auth/canva/resume/route');

const EVENT = '5b0e8a0e-8a52-4a4e-9b4e-2d6f1d1c2a11';
const MEDIA = '7c1f9b2e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const STATE = 's'.repeat(43);

function form(entries: Record<string, string> = {}): FormData {
  const data = new FormData();
  data.set('_csrf', 'ok');
  data.set('eventId', EVENT);
  for (const [key, value] of Object.entries(entries)) data.set(key, value);
  return data;
}

beforeEach(() => {
  apiFetch.mockReset();
  assertCsrf.mockReset();
  redirect.mockClear();
  revalidatePath.mockClear();
  token = 'session-token';
  jar.clear();
  cookieSets.length = 0;
  rotateSession.mockReset();
});

describe('the Meetup form’s Canva actions', () => {
  it('connects by sending the browser to Canva’s authorization URL, with the event to return to', async () => {
    apiFetch.mockResolvedValueOnce({
      authorizationUrl: 'https://www.canva.com/api/oauth/authorize?state=x',
      expiresAt: '2026-10-24T10:10:00.000Z',
    });
    await expect(connectCanva(undefined, form())).rejects.toThrow(
      'NEXT_REDIRECT https://www.canva.com/api/oauth/authorize?state=x',
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: '/me/canva/connect',
      body: { eventId: EVENT },
      accessToken: 'session-token',
    });
    // The event to come back to, even if the connection fails (TASK-234).
    expect(cookieSets).toEqual([
      {
        name: 'jg_canva_event',
        value: EVENT,
        options: expect.objectContaining({ httpOnly: true, path: '/api', maxAge: 3_600 }),
      },
    ]);
  });

  it('checks the CSRF token before calling anything', async () => {
    const { CsrfError } = await import('@/lib/server/csrf');
    assertCsrf.mockRejectedValueOnce(new CsrfError('This form has expired. Reload the page.'));
    expect(await openCanvaDesign(undefined, form())).toMatchObject({
      ok: false,
      code: 'forbidden',
    });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('opens the design and gives back its edit URL', async () => {
    apiFetch.mockResolvedValueOnce({ editUrl: 'https://www.canva.com/design/D1/edit' });
    expect(await openCanvaDesign(undefined, form())).toMatchObject({
      ok: true,
      data: { editUrl: 'https://www.canva.com/design/D1/edit' },
    });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/canva/design`,
    });
  });

  it('imports the design and makes it the event’s cover through the event’s own PATCH', async () => {
    apiFetch
      .mockResolvedValueOnce({
        id: MEDIA,
        variants: { medium: { url: 'https://cdn.jeiger.test/p.webp' } },
      })
      .mockResolvedValueOnce({});
    expect(await importCanvaDesign(undefined, form())).toMatchObject({
      ok: true,
      data: { id: MEDIA, approved: true },
    });
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: `/events/${EVENT}/canva/import`,
    });
    expect(apiFetch.mock.calls[1]?.[0]).toMatchObject({
      method: 'PATCH',
      path: `/events/${EVENT}`,
      body: { coverMediaId: MEDIA },
      accessToken: 'session-token',
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/events/${EVENT}/edit`);

    // Still in moderation: the cover is set and shows once it is approved.
    apiFetch.mockResolvedValueOnce({ id: MEDIA, variants: {} }).mockResolvedValueOnce({});
    expect(await importCanvaDesign(undefined, form())).toMatchObject({
      ok: true,
      data: { id: MEDIA, approved: false },
    });
  });

  it('sets no cover when the import is refused, and says the API’s sentence', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(409, {
        code: 'conflict',
        message: 'Open Canva and make a design first.',
        fieldErrors: [],
      }),
    );
    expect(await importCanvaDesign(undefined, form())).toMatchObject({
      ok: false,
      message: 'Open Canva and make a design first.',
    });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });
});

describe('GET /api/canva/callback', () => {
  it('forwards the code and state with the session, and lands on the event’s edit page', async () => {
    apiFetch.mockResolvedValueOnce({ eventId: EVENT });
    const response = await GET(
      new Request(`http://0.0.0.0:3000/api/canva/callback?code=the-code&state=${STATE}`),
    );
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      method: 'POST',
      path: '/me/canva/callback',
      body: { code: 'the-code', state: STATE },
      accessToken: 'session-token',
    });
    expect(response.status).toBe(303);
    const location = response.headers.get('location') ?? '';
    expect(location).toBe(`/events/${EVENT}/edit?canva=connected#details`);
    expect(location).not.toContain('the-code');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  it('sends a callback whose access token ran out on to the resume route, which alone gets the refresh cookie', async () => {
    token = undefined;
    const response = await GET(
      new Request(`http://0.0.0.0:3000/api/canva/callback?code=c&state=${STATE}`),
    );
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/api/auth/canva/resume?code=c&state=${STATE}`);
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('names every outcome on the event it started from, and spends the cookie', async () => {
    jar.set('jg_canva_event', EVENT);
    const malformed = await GET(
      new Request('http://0.0.0.0:3000/api/canva/callback?code=c&state=x'),
    );
    expect(malformed.headers.get('location')).toBe(`/events/${EVENT}/edit?canva=failed#details`);
    expect(jar.has('jg_canva_event')).toBe(false);

    // Canva's "access denied" comes back with an error and no code.
    jar.set('jg_canva_event', EVENT);
    const denied = await GET(
      new Request(`http://0.0.0.0:3000/api/canva/callback?error=access_denied&state=${STATE}`),
    );
    expect(denied.headers.get('location')).toBe(`/events/${EVENT}/edit?canva=cancelled#details`);
    expect(apiFetch).not.toHaveBeenCalled();

    jar.set('jg_canva_event', EVENT);
    apiFetch.mockRejectedValueOnce(
      new ApiError(422, { code: 'validation_failed', message: 'expired', fieldErrors: [] }),
    );
    const refused = await GET(
      new Request(`http://0.0.0.0:3000/api/canva/callback?code=c&state=${STATE}`),
    );
    expect(refused.headers.get('location')).toBe(`/events/${EVENT}/edit?canva=failed#details`);
  });

  it('lands on the home page, still named, when no event is known', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(422, { code: 'validation_failed', message: 'expired', fieldErrors: [] }),
    );
    const response = await GET(
      new Request(`http://0.0.0.0:3000/api/canva/callback?code=c&state=${STATE}`),
    );
    expect(response.headers.get('location')).toBe('/?canva=failed');
  });
});

describe('GET /api/auth/canva/resume (TASK-234)', () => {
  it('renews the session, then forwards the code with the new access token', async () => {
    token = undefined;
    rotateSession.mockResolvedValueOnce({
      ok: true,
      session: { tokens: { accessToken: 'renewed-token' } },
      viewer: {},
    });
    apiFetch.mockResolvedValueOnce({ eventId: EVENT });
    const response = await RESUME(
      new Request(`http://0.0.0.0:3000/api/auth/canva/resume?code=c&state=${STATE}`),
    );
    expect(rotateSession).toHaveBeenCalledTimes(1);
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({
      path: '/me/canva/callback',
      body: { code: 'c', state: STATE },
      accessToken: 'renewed-token',
    });
    expect(response.headers.get('location')).toBe(`/events/${EVENT}/edit?canva=connected#details`);
  });

  it('spends no refresh token while an access token is still there', async () => {
    apiFetch.mockResolvedValueOnce({ eventId: EVENT });
    await RESUME(new Request(`http://0.0.0.0:3000/api/auth/canva/resume?code=c&state=${STATE}`));
    expect(rotateSession).not.toHaveBeenCalled();
    expect(apiFetch.mock.calls[0]?.[0]).toMatchObject({ accessToken: 'session-token' });
  });

  it('says "failed" on the event when the session cannot be renewed, and sends nothing', async () => {
    token = undefined;
    jar.set('jg_canva_event', EVENT);
    rotateSession.mockResolvedValueOnce({ ok: false, error: undefined });
    const response = await RESUME(
      new Request(`http://0.0.0.0:3000/api/auth/canva/resume?code=c&state=${STATE}`),
    );
    expect(response.headers.get('location')).toBe(`/events/${EVENT}/edit?canva=failed#details`);
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
