/**
 * The pure logic the app is made of.
 *
 * Everything here is a function whose failure would be invisible on a device:
 * a deep link that routes to the wrong screen still *renders* one, a query
 * string that drops a filter still *returns* results, and a pinning plugin that
 * writes a malformed pin-set fails at a TLS handshake three weeks later on a
 * build nobody can debug. Those are the cases a Detox run cannot see and a
 * reviewer cannot either.
 */

import { query } from '@/lib/api/client';
import { describeError, fieldErrorsOf } from '@/lib/api/describe';
import { searchQueryString } from '@/lib/api/discovery';
import { ApiError, NetworkError } from '@/lib/api/http';
import { APP_SCHEME, pathFromDeepLink, shareUrlFor } from '@/lib/deep-links';
import { missingFontFamilies } from '@/lib/fonts';
import { pathFromNotification } from '@/lib/push/handlers';
import { optionsFor } from '@/components/ProfileFieldEditor';
import { firstPhoneCountry, phoneCountryOptions, regionOfLocale } from '@/lib/phone-country';
import type { CatalogueField } from '@/lib/api/profile';

const SITE = 'https://jeiger.test';

describe('deep links', () => {
  it('turns the app scheme into a path', () => {
    // `jeiger://events/1`, not `jeiger:///events/1`: the scheme's `//` swallowed
    // the leading slash on the way out, so it has to go back.
    expect(pathFromDeepLink(`${APP_SCHEME}://events/1`, SITE)).toBe('/events/1');
    expect(pathFromDeepLink(`${APP_SCHEME}://biz/nori-ramen`, SITE)).toBe('/biz/nori-ramen');
  });

  it('accepts an https link from our own origin and nobody else’s', () => {
    expect(pathFromDeepLink(`${SITE}/products/9`, SITE)).toBe('/products/9');
    // The check that matters: without it, a push carrying somebody else's URL
    // would be routed as though it were ours.
    expect(pathFromDeepLink('https://evil.example/products/9', SITE)).toBeNull();
  });

  it('keeps a query string, and refuses a traversal', () => {
    expect(pathFromDeepLink(`${SITE}/i/abc?token=xyz`, SITE)).toBe('/i/abc?token=xyz');
    // `DeepLinkTemplateSchema` refuses `..` separately from its allow-list,
    // because an allow-list cannot express it.
    expect(pathFromDeepLink(`${APP_SCHEME}://../../admin`, SITE)).toBeNull();
  });

  it('treats a bare scheme as the home screen', () => {
    // `jeiger://` is what a launcher shortcut or a share sheet with no path
    // produces, and "/" is the honest answer: open the app. Refusing it would
    // send the user to the not-found screen for tapping a valid link.
    expect(pathFromDeepLink(`${APP_SCHEME}://`, SITE)).toBe('/');
  });

  it('tolerates a bare path, which is what a link without a scheme degrades to', () => {
    expect(pathFromDeepLink('/collections', SITE)).toBe('/collections');
    expect(pathFromDeepLink('collections', SITE)).toBe('/collections');
  });

  it('builds the https form for sharing, and refuses an unsafe path', () => {
    expect(shareUrlFor('/products/9', SITE)).toBe(`${SITE}/products/9`);
    expect(shareUrlFor('/../admin', SITE)).toBeNull();
  });

  it('is null for an empty or unparseable link rather than throwing', () => {
    // A stale link in a two-year-old email should open the app, not break it.
    expect(pathFromDeepLink('', SITE)).toBeNull();
    expect(pathFromDeepLink('   ', SITE)).toBeNull();
  });
});

describe('a push payload’s destination', () => {
  it('reads `data.deepLink`, which is where the dispatcher puts it', () => {
    // `push.processor.ts` sends the link as data rather than as text in the
    // body, "because putting the link in the visible text would show the user a
    // URL they cannot usefully tap".
    expect(pathFromNotification({ deepLink: `${APP_SCHEME}://events/1` })).toBe('/events/1');
  });

  it('is null for a push with no link, which opens the app and nothing more', () => {
    expect(pathFromNotification({})).toBeNull();
    expect(pathFromNotification(null)).toBeNull();
    expect(pathFromNotification('nonsense')).toBeNull();
    expect(pathFromNotification({ deepLink: 42 })).toBeNull();
  });

  it('applies the same allow-list as a tapped link', () => {
    expect(pathFromNotification({ deepLink: `${APP_SCHEME}://../../admin` })).toBeNull();
  });
});

describe('the query string', () => {
  it('skips undefined rather than sending the literal "undefined"', () => {
    // `URLSearchParams` would stringify it, and the API's DTOs then reject the
    // value — so an optional filter nobody set would fail the whole request.
    expect(query({ a: 'x', b: undefined })).toBe('?a=x');
    expect(query({ a: undefined })).toBe('');
  });

  it('repeats a parameter for an array, and skips an empty one', () => {
    // `@QueryArray()` parses `?types=a&types=b`; one value containing a comma
    // matches nothing.
    expect(query({ types: ['business', 'event'] })).toBe('?types=business&types=event');
    expect(query({ types: [] })).toBe('');
  });

  it('encodes booleans and numbers', () => {
    expect(query({ openNow: true, limit: 20 })).toBe('?openNow=true&limit=20');
  });
});

describe('the search query', () => {
  it('flattens a bounding box into four parameters', () => {
    const out = searchQueryString({ bounds: { north: 1, south: 0, east: 3, west: 2 } });
    expect(out).toContain('north=1');
    expect(out).toContain('south=0');
    expect(out).toContain('east=3');
    expect(out).toContain('west=2');
  });

  it('sends a point as lat/lon — the API’s own spelling', () => {
    const out = searchQueryString({ near: { latitude: 51.5, longitude: -0.1 }, radiusKm: 5 });
    expect(out).toContain('lat=51.5');
    // `lon`, not `lng`. Getting this wrong is a search that silently ignores
    // the user's location.
    expect(out).toContain('lon=-0.1');
    expect(out).not.toContain('lng=');
  });

  it('sends nothing for an empty query', () => {
    expect(searchQueryString({})).toBe('');
  });
});

describe('error copy', () => {
  it('uses the server’s words for an ApiError', () => {
    const error = new ApiError(409, {
      code: 'conflict',
      message: 'That email is already registered.',
      fieldErrors: [],
    });
    expect(describeError(error)).toBe('That email is already registered.');
  });

  it('uses a generic line for a transport failure', () => {
    // Deliberately not the underlying text, which names internal hostnames on
    // Android.
    expect(describeError(new NetworkError())).toContain('Could not reach JEIGER');
    expect(
      describeError(new NetworkError(new Error('connect ECONNREFUSED 10.0.2.2:3001'))),
    ).not.toContain('10.0.2.2');
  });

  it('says something rather than leaking a stack for anything else', () => {
    expect(describeError(new TypeError('x is not a function'))).toBe(
      'Something went wrong. Try again.',
    );
  });

  it('indexes field errors by their dotted path, which is what a form needs', () => {
    const error = new ApiError(422, {
      code: 'validation_failed',
      message: 'Check the form.',
      fieldErrors: [
        // `code` as well as `path` and `message`: `FieldErrorSchema` is
        // `.strict()` and the API always sends all three, so a fixture with
        // two would be testing a shape the server never produces.
        { path: 'password', code: 'too_small', message: 'Too short.' },
        { path: 'email', code: 'conflict', message: 'Already registered.' },
      ],
    });
    expect(fieldErrorsOf(error)).toEqual({
      password: 'Too short.',
      email: 'Already registered.',
    });
    expect(fieldErrorsOf(new NetworkError())).toEqual({});
  });

  it('reads a module’s own field errors from `details` too (TASK-228)', () => {
    // The participant row's 400 keeps its field errors under `details`, as
    // every module refusal does; reading only the envelope's list left
    // "That participant is not well formed." on screen with no box marked.
    const error = new ApiError(400, {
      code: 'validation_failed',
      message: 'That participant is not well formed.',
      fieldErrors: [],
      details: {
        reason: 'invalid',
        fieldErrors: [{ field: 'phone', message: 'Expected an E.164 phone number' }],
      },
    });
    expect(fieldErrorsOf(error)).toEqual({ phone: 'Expected an E.164 phone number' });
  });
});

describe('the participant row’s phone country (TASK-228)', () => {
  it('reads a region from a locale tag without Intl.Locale', () => {
    expect(regionOfLocale('en-US')).toBe('US');
    expect(regionOfLocale('fil_PH')).toBe('PH');
    expect(regionOfLocale('zh-Hant-TW')).toBe('TW');
    expect(regionOfLocale('en')).toBeUndefined();
    expect(regionOfLocale(undefined)).toBeUndefined();
  });

  it('takes the first source that answers a known country, in order', async () => {
    const asked: string[] = [];
    const source = (name: string, answer: string | null) => async () => {
      asked.push(name);
      return answer;
    };
    await expect(
      firstPhoneCountry([
        async () => {
          asked.push('edge');
          throw new Error('offline');
        },
        source('account', 'ZZ'),
        source('phone', 'ph'),
        source('language', 'US'),
      ]),
    ).resolves.toBe('PH');
    expect(asked).toEqual(['edge', 'account', 'phone']);
  });

  it('offers every country with its calling code, named and sorted', () => {
    const options = phoneCountryOptions();
    expect(options.length).toBeGreaterThan(200);
    expect(options.find((option) => option.value === 'US')?.label).toMatch(/\(\+1\)$/u);
    const names = options.map((option) => option.label.replace(/ \(\+\d+\)$/u, ''));
    const sorted = names.slice();
    sorted.sort((a, b) => a.localeCompare(b));
    expect(names).toEqual(sorted);
  });
});

describe('the font map', () => {
  it('covers every family the design system’s type roles name', () => {
    // A missing family falls back to the system face *silently*, which
    // `packages/ui-native/src/theme.ts` calls "the most common way a native
    // design system looks subtly wrong".
    expect(missingFontFamilies()).toEqual([]);
  });

  it('reports the gap rather than throwing, so a test names all of them at once', () => {
    expect(missingFontFamilies({}, ['Sora_400Regular', 'Manrope_400Regular'])).toEqual([
      'Sora_400Regular',
      'Manrope_400Regular',
    ]);
  });
});

describe('a profile field’s options', () => {
  const base = {
    key: 'height',
    label: 'Height',
    type: 'single_select',
  } as unknown as CatalogueField;

  it('uses the inline list when the field carries one', () => {
    const field = {
      ...base,
      options: { source: 'inline', options: [{ key: 'a', label: 'A', position: 0 }] },
    } as unknown as CatalogueField;

    expect(optionsFor(field)).toEqual([{ key: 'a', label: 'A', position: 0 }]);
  });

  it('resolves a catalogue reference from what the screen fetched', () => {
    const field = {
      ...base,
      options: { source: 'catalog', catalog: 'interests' },
    } as unknown as CatalogueField;

    expect(optionsFor(field, { interests: [{ key: 'food', label: 'Food' }] })).toEqual([
      { key: 'food', label: 'Food' },
    ]);
    // A catalogue still loading, or one that failed: no options rather than a
    // crash, so the label and the privacy control still render.
    expect(optionsFor(field, {})).toEqual([]);
  });

  it('is empty for a field whose answers are not a list JEIGER holds', () => {
    const field = { ...base, options: { source: 'none' } } as unknown as CatalogueField;
    expect(optionsFor(field)).toEqual([]);
  });
});
