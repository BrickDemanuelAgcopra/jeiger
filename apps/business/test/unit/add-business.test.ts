/**
 * Add a business, from what people type to what the API takes (TASK-195b,
 * `BIZ-2`).
 *
 * The owner's first try on prod refused itself before reaching the API: a local
 * phone, a site without `https://` and no latitude are what people have, and
 * the strict schema takes none of them. These pin the readers in
 * `lib/add-business-form.ts` and the action that uses them — what it sends,
 * the geocoder fallback, and that a missing pin comes back as a field error on
 * the Map location control rather than as one sentence.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const apiFetch = vi.fn();
const authoriseAccount = vi.fn(async () => ({ ok: true as const, token: 'token' }));

vi.mock('server-only', () => ({}));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@/lib/server/bff', () => ({ forwardedFromHeaders: async () => ({}) }));
vi.mock('@/actions/guard', () => ({ authoriseAccount }));
vi.mock('@/lib/server/api-client', async () => {
  const actual =
    await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
  return { ...actual, apiFetch };
});

const { addBusinessAction, withdrawSubmissionAction } =
  await import('@/actions/submission.actions');
const { ApiError } = await import('@/lib/server/api-client');
const { addressQuery, controlFor, normalisePhone, normaliseWebsite, parsePin } =
  await import('@/lib/add-business-form');

const CATEGORY = '00000000-0000-4000-8000-000000000001';

function formOf(entries: Record<string, string>): FormData {
  const form = new FormData();
  for (const [name, value] of Object.entries(entries)) form.append(name, value);
  return form;
}

const typed = {
  name: 'Harbour Hotel',
  contactEmail: 'owner@example.com',
  phone: '(415) 555-0123',
  website: 'example.com',
  categoryIds: CATEGORY,
  line1: '1 Market Street',
  locality: 'San Francisco',
  country: 'us',
};

describe('parsePin', () => {
  it.each([
    ['40.7128, -74.0060', { latitude: 40.7128, longitude: -74.006 }],
    ['40.7128 -74.0060', { latitude: 40.7128, longitude: -74.006 }],
    [
      'https://www.google.com/maps/place/X/@37.7941,-122.3951,17z',
      { latitude: 37.7941, longitude: -122.3951 },
    ],
    [
      'https://www.google.com/maps/place/X/@37.79,-122.39,17z/data=!3d37.7941!4d-122.3951',
      { latitude: 37.7941, longitude: -122.3951 },
    ],
    ['https://maps.google.com/?q=51.5007,-0.1246', { latitude: 51.5007, longitude: -0.1246 }],
    ['https://maps.apple.com/?ll=48.8584,2.2945&q=Tower', { latitude: 48.8584, longitude: 2.2945 }],
    [
      'https://www.openstreetmap.org/#map=17/35.6586/139.7454',
      { latitude: 35.6586, longitude: 139.7454 },
    ],
  ])('reads %s', (raw, pin) => {
    expect(parsePin(raw)).toEqual(pin);
  });

  it.each(['', 'somewhere downtown', '0, 0', '91, 10', '10, 181', undefined])(
    'finds no pin in %s',
    (raw) => {
      expect(parsePin(raw)).toBeUndefined();
    },
  );
});

describe('normalisePhone / normaliseWebsite / controlFor / addressQuery', () => {
  it('reads a local number for the chosen country, and keeps one it cannot read', () => {
    expect(normalisePhone('(415) 555-0123', 'US')).toBe('+14155550123');
    expect(normalisePhone('+44 20 7946 0958', undefined)).toBe('+442079460958');
    expect(normalisePhone('call us', 'US')).toBe('call us');
  });

  it('adds https:// only when there is no scheme', () => {
    expect(normaliseWebsite('example.com')).toBe('https://example.com');
    expect(normaliseWebsite('http://example.com')).toBe('http://example.com');
  });

  it('maps the schema’s and the API’s paths onto the flat controls', () => {
    expect(controlFor('coordinates')).toBe('pin');
    expect(controlFor('coordinates.latitude')).toBe('pin');
    expect(controlFor('categoryIds.0')).toBe('categoryIds');
    expect(controlFor('address.line1')).toBe('line1');
    expect(controlFor('payload.address.country')).toBe('country');
    expect(controlFor('phone')).toBe('phone');
  });

  it('builds a geocoder query only when there is a street', () => {
    expect(addressQuery({ locality: 'Paris' })).toBeUndefined();
    expect(addressQuery({ line1: '1 Market Street', locality: 'SF', country: 'US' })).toBe(
      '1 Market Street, SF, US',
    );
  });
});

describe('addBusinessAction', () => {
  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('sends what was typed in the strict shape', async () => {
    apiFetch.mockResolvedValueOnce({ id: 'submission' });
    const result = await addBusinessAction(
      undefined,
      formOf({ ...typed, pin: 'https://www.google.com/maps/@37.7941,-122.3951,17z' }),
    );

    expect(result.ok).toBe(true);
    expect(apiFetch).toHaveBeenCalledOnce();
    const request = apiFetch.mock.calls[0]?.[0] as { path: string; body: unknown };
    expect(request.path).toBe('/businesses/submissions');
    expect(request.body).toEqual({
      kind: 'add',
      payload: {
        name: 'Harbour Hotel',
        categoryIds: [CATEGORY],
        address: {
          line1: '1 Market Street',
          line2: null,
          locality: 'San Francisco',
          region: null,
          postalCode: null,
          country: 'US',
        },
        coordinates: { latitude: 37.7941, longitude: -122.3951 },
        phone: '+14155550123',
        website: 'https://example.com',
        contactEmail: 'owner@example.com',
      },
    });
  });

  it('sends the chosen primary category first, which is how the listing picks it (TASK-271)', async () => {
    const second = '00000000-0000-4000-8000-000000000002';
    apiFetch.mockResolvedValueOnce({ id: 'submission' });
    const form = formOf({ ...typed, pin: '37.7941, -122.3951', primaryCategoryId: second });
    form.append('categoryIds', second);
    await addBusinessAction(undefined, form);
    const request = apiFetch.mock.calls[0]?.[0] as { body: { payload: { categoryIds: string[] } } };
    expect(request.body.payload.categoryIds).toEqual([second, CATEGORY]);
  });

  it('lands on the new listing’s dashboard once the API has made it (TASK-266)', async () => {
    const id = '0b5f8a0e-6c1d-4b8e-9a3f-2d7c1e4b5a69';
    apiFetch.mockResolvedValueOnce({ id: 'submission', businessId: id });
    await expect(
      addBusinessAction(
        undefined,
        formOf({ ...typed, pin: 'https://www.google.com/maps/@37.7941,-122.3951,17z' }),
      ),
    ).rejects.toMatchObject({ digest: expect.stringContaining(`/b/${id}?added=1`) });
  });

  it('with no pin, geocodes the address and sends the first answer', async () => {
    apiFetch
      .mockResolvedValueOnce({
        provider: 'nominatim',
        cached: false,
        results: [
          {
            formattedAddress: '1 Market St',
            coordinates: { latitude: 37.79, longitude: -122.39 },
            country: 'US',
            region: null,
            locality: null,
            postalCode: null,
          },
        ],
      })
      .mockResolvedValueOnce({ id: 'submission' });

    const result = await addBusinessAction(undefined, formOf(typed));

    expect(result.ok).toBe(true);
    const geocode = apiFetch.mock.calls[0]?.[0] as { path: string };
    expect(geocode.path).toBe(
      `/geo/geocode?${new URLSearchParams({ q: '1 Market Street, San Francisco, US', limit: '1' }).toString()}`,
    );
    const submit = apiFetch.mock.calls[1]?.[0] as {
      body: { payload: { coordinates: unknown } };
    };
    expect(submit.body.payload.coordinates).toEqual({ latitude: 37.79, longitude: -122.39 });
  });

  it('with no pin and no geocoder, refuses on the Map location control and sends nothing', async () => {
    apiFetch.mockRejectedValueOnce(
      new ApiError(503, {
        code: 'service_unavailable',
        message: 'No geocoding provider is selected.',
        fieldErrors: [],
      } as never),
    );

    const result = await addBusinessAction(undefined, formOf(typed));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.fieldErrors.map((error) => controlFor(error.path))).toContain('pin');
    expect(result.message).not.toBe('That business could not be submitted.');
    // The geocode attempt only: no submission was sent.
    expect(apiFetch).toHaveBeenCalledOnce();
  });

  it('names every field the schema refuses', async () => {
    const result = await addBusinessAction(
      undefined,
      formOf({ contactEmail: 'not-an-email', pin: '40.7, -74.0', phone: 'call us' }),
    );

    expect(result.ok).toBe(false);
    if (result.ok) return;
    const controls = new Set(result.fieldErrors.map((error) => controlFor(error.path)));
    for (const control of ['name', 'contactEmail', 'phone', 'categoryIds', 'line1', 'country']) {
      expect(controls).toContain(control);
    }
    expect(apiFetch).not.toHaveBeenCalled();
  });
});

describe('withdrawSubmissionAction (prod, 2026-12-06)', () => {
  const id = '34836353-530a-4c01-a518-a20f707d57a7';

  beforeEach(() => {
    apiFetch.mockReset();
  });

  it('deletes the submission and lands back on the home it was pressed on', async () => {
    apiFetch.mockResolvedValueOnce({ id, status: 'withdrawn' });
    await expect(
      withdrawSubmissionAction(formOf({ submissionId: id, from: 'home' })),
    ).rejects.toMatchObject({ digest: expect.stringContaining('/?withdrawn=1') });
    expect(apiFetch).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'DELETE', path: `/businesses/submissions/${id}` }),
    );
  });

  it('says it failed, on My submissions, when the API refuses', async () => {
    apiFetch.mockRejectedValueOnce(new Error('decided'));
    await expect(withdrawSubmissionAction(formOf({ submissionId: id }))).rejects.toMatchObject({
      digest: expect.stringContaining('/start?withdrawn=0'),
    });
  });

  it('sends nothing for an id that is not one', async () => {
    await expect(withdrawSubmissionAction(formOf({ submissionId: '../me' }))).rejects.toMatchObject(
      { digest: expect.stringContaining('withdrawn=0') },
    );
    expect(apiFetch).not.toHaveBeenCalled();
  });
});
