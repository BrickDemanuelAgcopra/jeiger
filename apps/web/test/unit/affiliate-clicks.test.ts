/**
 * Following an affiliate link and claiming it at sign-in (TASK-106p · `MON-4`;
 * ADR-164 §3).
 *
 * - The cookie codec keeps several clicks, newest last, each only while its
 *   window is open, and never anything it cannot read.
 * - `/a/:code` records the click with the forwarded client, lands on the
 *   target's public page, and keeps the click id in an `HttpOnly` cookie; a
 *   link that cannot be followed lands on a sentence and the code goes nowhere.
 * - `claimKeptClicks` claims every kept click with the new session's token and
 *   keeps only the ones the API could not be asked about.
 * - `/a` is public: a signed-out visitor follows it.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const rawApiFetch = vi.fn();
const jar = new Map<string, string>();
const store = {
  get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
  has: (name: string) => jar.has(name),
  set: vi.fn((name: string, value: string) => {
    jar.set(name, value);
  }),
  delete: vi.fn((name: string) => {
    jar.delete(name);
  }),
};
let token: string | undefined;

vi.mock('server-only', () => ({}));
vi.mock('next/headers', () => ({ cookies: async () => store }));
vi.mock('@/lib/server/env', () => ({
  serverEnv: () => ({ NEXT_PUBLIC_SITE_URL: 'https://jeiger.app' }),
}));
vi.mock('@/lib/server/session', () => ({ accessToken: async () => token }));
vi.mock('@/lib/server/api-client', () => ({ rawApiFetch }));
vi.mock('@/lib/server/bff', async () => {
  const actual = await vi.importActual<typeof import('@/lib/server/bff')>('@/lib/server/bff');
  return { ...actual, forwardedFromHeaders: async () => ({ forwardedFor: '198.51.100.4' }) };
});

const { MAX_KEPT_CLICKS, keepClick, keptClicksMaxAge, parseKeptClicks, serializeKeptClicks } =
  await import('@/lib/affiliate-clicks');
const { claimKeptClicks } = await import('@/lib/server/affiliate-clicks');
const { GET } = await import('@/app/(consumer)/a/[code]/route');
const { AFFILIATE_CLICKS_COOKIE } = await import('@/lib/cookies');
const { isPublicPath } = await import('@/lib/routes');

const NOW = Date.parse('2026-10-05T12:00:00.000Z');
const DAY = 86_400_000;
const CLICK = (n: number): string => `0b6c0000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PRODUCT = '0b6c0000-0000-4000-8000-0000000000aa';

beforeEach(() => {
  rawApiFetch.mockReset();
  store.set.mockClear();
  store.delete.mockClear();
  jar.clear();
  token = undefined;
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
});

describe('the kept clicks', () => {
  it('round-trips, newest last, whole seconds', () => {
    const kept = keepClick(
      keepClick([], { clickId: CLICK(1), expiresAt: NOW + DAY + 456 }, NOW),
      { clickId: CLICK(2), expiresAt: NOW + 2 * DAY },
      NOW,
    );
    expect(parseKeptClicks(serializeKeptClicks(kept), NOW)).toEqual([
      { clickId: CLICK(1), expiresAt: NOW + DAY },
      { clickId: CLICK(2), expiresAt: NOW + 2 * DAY },
    ]);
    expect(keptClicksMaxAge(kept, NOW)).toBe(2 * 86_400);
  });

  it('moves a click followed again to the end rather than keeping it twice', () => {
    let kept = keepClick([], { clickId: CLICK(1), expiresAt: NOW + DAY }, NOW);
    kept = keepClick(kept, { clickId: CLICK(2), expiresAt: NOW + DAY }, NOW);
    kept = keepClick(kept, { clickId: CLICK(1), expiresAt: NOW + 3 * DAY }, NOW);
    expect(kept.map((click) => click.clickId)).toEqual([CLICK(2), CLICK(1)]);
  });

  it('drops closed windows and the oldest past the cap', () => {
    let kept = keepClick([], { clickId: CLICK(0), expiresAt: NOW + 1_000 }, NOW);
    for (let n = 1; n <= MAX_KEPT_CLICKS; n += 1) {
      kept = keepClick(kept, { clickId: CLICK(n), expiresAt: NOW + DAY }, NOW);
    }
    expect(kept).toHaveLength(MAX_KEPT_CLICKS);
    expect(kept[0]?.clickId).toBe(CLICK(1));
    expect(parseKeptClicks(serializeKeptClicks(kept), NOW + 2 * DAY)).toEqual([]);
    expect(keepClick([], { clickId: CLICK(1), expiresAt: NOW }, NOW)).toEqual([]);
  });

  it('reads nothing it cannot read', () => {
    for (const value of [
      undefined,
      '',
      'garbage',
      `${CLICK(1)}`,
      `not-a-uuid-at-all-not-a-uuid-at-all.9999999999`,
      `${CLICK(1)}.abc`,
      'x'.repeat(2_001),
    ]) {
      expect(parseKeptClicks(value, NOW), String(value)).toEqual([]);
    }
    const good = `${CLICK(1)}.${(NOW + DAY) / 1_000}`;
    expect(parseKeptClicks(`junk,${good},${good}`, NOW)).toHaveLength(1);
  });
});

function answer(status: number, body: unknown = null): Response {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

async function follow(code: string): Promise<Response> {
  return GET(
    new Request(`https://jeiger.app/a/${code}`, {
      headers: { 'x-forwarded-for': '203.0.113.7', 'user-agent': 'test' },
    }),
    { params: Promise.resolve({ code }) },
  );
}

describe('/a/:code', () => {
  const click = {
    clickId: CLICK(7),
    targetKind: 'product',
    targetId: PRODUCT,
    expiresAt: new Date(NOW + 30 * DAY).toISOString(),
  };

  it('records the click with the forwarded client and lands on the product, keeping the id', async () => {
    rawApiFetch.mockResolvedValueOnce(answer(201, click));
    const response = await follow('abcde-fghjk');
    expect(rawApiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: '/affiliate-clicks',
        body: { code: 'ABCDEFGHJK', surface: 'web' },
        forward: expect.objectContaining({ forwardedFor: '203.0.113.7' }),
      }),
    );
    expect(rawApiFetch.mock.calls[0]?.[0]).not.toHaveProperty('accessToken');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/products/${PRODUCT}`);
    expect(response.headers.get('cache-control')).toBe('no-store');
    const cookie = response.headers.get('set-cookie') ?? '';
    expect(cookie).toContain(`${AFFILIATE_CLICKS_COOKIE}=`);
    expect(cookie).toContain(CLICK(7));
    expect(cookie).toMatch(/HttpOnly/iu);
    expect(cookie).toMatch(/SameSite=lax/iu);
    expect(cookie).toMatch(/Secure/iu);
    expect(cookie).toContain(`Max-Age=${30 * 86_400}`);
  });

  it('lands a venue link on /businesses/:id and keeps the clicks already held', async () => {
    jar.set(AFFILIATE_CLICKS_COOKIE, `${CLICK(1)}.${(NOW + DAY) / 1_000}`);
    rawApiFetch.mockResolvedValueOnce(answer(201, { ...click, targetKind: 'venue' }));
    const response = await follow('ABCDEFGHJK');
    expect(response.headers.get('location')).toBe(`/businesses/${PRODUCT}`);
    const cookie = decodeURIComponent(response.headers.get('set-cookie') ?? '');
    expect(cookie).toContain(`${CLICK(1)}.`);
    expect(cookie).toContain(`${CLICK(7)}.`);
  });

  it('sends a signed-in visitor’s token so the API claims at once, and still keeps the id', async () => {
    token = 'access';
    rawApiFetch.mockResolvedValueOnce(answer(201, click));
    const response = await follow('ABCDEFGHJK');
    expect(rawApiFetch.mock.calls[0]?.[0]).toMatchObject({ accessToken: 'access' });
    expect(response.headers.get('set-cookie')).toContain(CLICK(7));
  });

  it('lands a link that cannot be followed on a sentence, and keeps nothing', async () => {
    for (const status of [404, 403]) {
      rawApiFetch.mockResolvedValueOnce(answer(status, { code: 'not_found' }));
      const response = await follow('ABCDEFGHJK');
      expect(response.headers.get('location')).toBe('/a?link=unavailable');
      expect(response.headers.get('set-cookie')).toBeNull();
    }
  });

  it('never asks the API about a code that cannot be one', async () => {
    for (const code of ['ABCDEFGHJ', 'ABCDEFGHJ0', '..%2F..%2Fadmin', '%E0%A4%A']) {
      const response = await follow(code);
      expect(response.headers.get('location')).toBe('/a?link=unavailable');
    }
    expect(rawApiFetch).not.toHaveBeenCalled();
  });

  it('says it failed when the API could not be asked or answered nonsense', async () => {
    rawApiFetch.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    expect((await follow('ABCDEFGHJK')).headers.get('location')).toBe('/a?link=failed');
    rawApiFetch.mockResolvedValueOnce(answer(429, { code: 'rate_limited' }));
    expect((await follow('ABCDEFGHJK')).headers.get('location')).toBe('/a?link=failed');
    rawApiFetch.mockResolvedValueOnce(answer(201, { clickId: 'x' }));
    expect((await follow('ABCDEFGHJK')).headers.get('location')).toBe('/a?link=failed');
  });

  it('is public, and does not open /account to a signed-out visitor', () => {
    expect(isPublicPath('/a/ABCDEFGHJK')).toBe(true);
    expect(isPublicPath('/a')).toBe(true);
    expect(isPublicPath('/account')).toBe(false);
    expect(isPublicPath('/appointments')).toBe(false);
  });
});

describe('claiming at sign-in', () => {
  const kept = (...ids: number[]): string =>
    ids.map((n) => `${CLICK(n)}.${(NOW + DAY) / 1_000}`).join(',');

  it('claims every kept click with the new token, then forgets them', async () => {
    jar.set(AFFILIATE_CLICKS_COOKIE, kept(1, 2));
    rawApiFetch.mockResolvedValue(answer(204));
    await claimKeptClicks('fresh');
    expect(rawApiFetch).toHaveBeenCalledTimes(2);
    expect(rawApiFetch).toHaveBeenCalledWith(
      expect.objectContaining({
        method: 'POST',
        path: `/affiliate-clicks/${CLICK(1)}/claim`,
        accessToken: 'fresh',
        forward: { forwardedFor: '198.51.100.4' },
      }),
    );
    expect(jar.has(AFFILIATE_CLICKS_COOKIE)).toBe(false);
  });

  it('keeps only a click the API could not be asked about', async () => {
    jar.set(AFFILIATE_CLICKS_COOKIE, kept(1, 2, 3));
    rawApiFetch
      .mockResolvedValueOnce(answer(204))
      .mockResolvedValueOnce(answer(503))
      .mockRejectedValueOnce(new Error('ECONNRESET'));
    await claimKeptClicks('fresh');
    expect(parseKeptClicks(jar.get(AFFILIATE_CLICKS_COOKIE), NOW).map((c) => c.clickId)).toEqual([
      CLICK(2),
      CLICK(3),
    ]);
    expect(store.set).toHaveBeenCalledWith(
      AFFILIATE_CLICKS_COOKIE,
      expect.any(String),
      expect.objectContaining({ httpOnly: true, path: '/', maxAge: 86_400 }),
    );
  });

  it('asks nothing when nothing is kept, and clears an unreadable cookie', async () => {
    await claimKeptClicks('fresh');
    expect(rawApiFetch).not.toHaveBeenCalled();
    jar.set(AFFILIATE_CLICKS_COOKIE, 'garbage');
    await claimKeptClicks('fresh');
    expect(rawApiFetch).not.toHaveBeenCalled();
    expect(jar.has(AFFILIATE_CLICKS_COOKIE)).toBe(false);
  });
});
