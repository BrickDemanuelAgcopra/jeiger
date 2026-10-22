/**
 * TASK-133 · `EVT-6`, PRD §12 q1236 — the phone box's country picker.
 *
 * The list is every country `libphonenumber-js` reads, named in the viewer's
 * language with its calling code. The default is the first of: the host's last
 * pick (cookie), the edge's visitor country (`GET /geo/resolve?source=ip`), the
 * account's country, its own phone's country (`GET /me/country-hints`), the
 * `Accept-Language` region — and nothing, never a guess, when all are empty.
 * The prod operator found the header-only default always empty on prod.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const inbound = new Map<string, string>();
const jar = new Map<string, string>();
const written: { name: string; value: string; flags: Record<string, unknown> }[] = [];
const deleted: string[] = [];
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => inbound.get(name) ?? null }),
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { name, value: jar.get(name) } : undefined),
    set: (name: string, value: string, flags: Record<string, unknown>) =>
      written.push({ name, value, flags }),
    delete: (name: string) => deleted.push(name),
  }),
}));

let token: string | undefined;
vi.mock('@/lib/server/session', () => ({ accessToken: async () => token }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/lib/server/env', () => ({
  serverEnv: () => ({ NEXT_PUBLIC_SITE_URL: 'https://jeiger.com' }),
}));

const answers = new Map<string, unknown>();
const apiFetch = vi.fn(async ({ path }: { path: string }) => {
  const answer = answers.get(path);
  if (answer instanceof Error) throw answer;
  return answer;
});
vi.mock('@/lib/server/api-client', () => ({ apiFetch }));

const { acceptLanguageCountry, phoneCountryOptions, rememberPhoneCountry, viewerPhoneDefault } =
  await import('@/lib/server/phone-countries');

const RESOLVE = '/geo/resolve?source=ip';
const HINTS = '/me/country-hints';

beforeEach(() => {
  inbound.clear();
  jar.clear();
  answers.clear();
  written.length = 0;
  deleted.length = 0;
  apiFetch.mockClear();
  token = 'access-token';
  answers.set(RESOLVE, { country: null });
  answers.set(HINTS, { country: null, phoneCountry: null });
});

describe('phoneCountryOptions', () => {
  it('names each country for the viewer, with its calling code, sorted by that name', () => {
    const english = phoneCountryOptions('en');
    expect(english).toContainEqual({ value: 'PH', label: 'Philippines (+63)' });
    expect(english).toContainEqual({ value: 'GB', label: 'United Kingdom (+44)' });
    const labels = english.map((option) => option.label);
    expect(labels).toEqual(labels.toSorted((a, b) => a.localeCompare(b, 'en')));

    expect(phoneCountryOptions('es')).toContainEqual({ value: 'PH', label: 'Filipinas (+63)' });
  });
});

describe('viewerPhoneDefault', () => {
  it("is the host's last pick first, and then asks the API nothing", async () => {
    jar.set('jg_phone_country', 'ph');
    answers.set(RESOLVE, { country: 'DE' });
    expect(await viewerPhoneDefault()).toEqual({ country: 'PH', step: 'remembered' });
    expect(apiFetch).not.toHaveBeenCalled();
  });

  it('is the edge country the API reads from the configured header next', async () => {
    answers.set(RESOLVE, { country: 'DE' });
    answers.set(HINTS, { country: 'US', phoneCountry: 'PH' });
    expect(await viewerPhoneDefault()).toEqual({ country: 'DE', step: 'edge' });
    expect(apiFetch).toHaveBeenCalledTimes(1);
  });

  it("is the account's country when the edge has none", async () => {
    answers.set(HINTS, { country: 'US', phoneCountry: 'PH' });
    expect(await viewerPhoneDefault()).toEqual({ country: 'US', step: 'account' });
  });

  it("is the country of the account's own phone next, asking for the hints once", async () => {
    answers.set(HINTS, { country: null, phoneCountry: 'PH' });
    expect(await viewerPhoneDefault()).toEqual({ country: 'PH', step: 'phone' });
    expect(apiFetch.mock.calls.filter(([request]) => request.path === HINTS)).toHaveLength(1);
  });

  it('is the Accept-Language region next, and signed out asks for no hints', async () => {
    token = undefined;
    inbound.set('accept-language', 'en-PH,en;q=0.9');
    expect(await viewerPhoneDefault()).toEqual({ country: 'PH', step: 'language' });
    expect(apiFetch.mock.calls.map(([request]) => request.path)).toEqual([RESOLVE]);
  });

  it('carries on past a step whose API call fails', async () => {
    answers.set(RESOLVE, new Error('api-core is down'));
    answers.set(HINTS, new Error('api-core is down'));
    inbound.set('accept-language', 'fil-PH');
    expect(await viewerPhoneDefault()).toEqual({ country: 'PH', step: 'language' });
  });

  it('is nothing when every step is empty or names a country the library does not read', async () => {
    jar.set('jg_phone_country', 'ZZ');
    answers.set(RESOLVE, { country: 'XX' });
    inbound.set('accept-language', 'en');
    expect(await viewerPhoneDefault()).toBeUndefined();
  });
});

describe('acceptLanguageCountry', () => {
  it.each([
    ['en-PH', 'PH'],
    ['en-ph', 'PH'],
    ['es-419, fr-CA;q=0.5', 'CA'],
    ['en;q=1, de-DE;q=0.8', 'DE'],
    ['fr-FR;q=0.3, en-GB;q=0.9', 'GB'],
    ['zh-Hant-TW', 'TW'],
  ])('reads %s as %s', (header, country) => {
    expect(acceptLanguageCountry(header)).toBe(country);
  });

  it.each([[null], [''], ['*'], ['en'], ['en-PH;q=0'], ['not a tag!!']])(
    'reads %s as nothing',
    (header) => {
      expect(acceptLanguageCountry(header)).toBeUndefined();
    },
  );
});

describe('rememberPhoneCountry', () => {
  it('keeps a two-letter code the library reads, HttpOnly, for a year', async () => {
    await rememberPhoneCountry('ph');
    expect(written).toEqual([
      {
        name: 'jg_phone_country',
        value: 'PH',
        flags: expect.objectContaining({
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
          maxAge: 31_536_000,
        }),
      },
    ]);
  });

  it.each([[undefined], [''], ['ZZ'], ['PHL'], ['<script>']])(
    'forgets the pick for %s rather than storing it',
    async (picked) => {
      await rememberPhoneCountry(picked);
      expect(written).toEqual([]);
      expect(deleted).toEqual(['jg_phone_country']);
    },
  );
});
