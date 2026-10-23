/**
 * What a client draws of a storefront (TASK-107h, moved from the web's
 * TASK-107g `brand-view.ts`): the core fallback is the catalogue's, only the
 * catalogue's colour shape is painted, and a logo comes only from the CDN's
 * origin — read without `URL`, and never admitting what WHATWG's parser would
 * place on another origin.
 */

import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import {
  BrandPresentationSchema,
  CORE_STOREFRONT,
  brandAssetSrc,
  brandColorsDrawn,
  configKey,
  httpOriginOf,
} from '../src/index.js';

describe('CORE_STOREFRONT', () => {
  it("is the catalogue's defaults, and a valid GET /brand answer", () => {
    expect(CORE_STOREFRONT).toEqual({
      brand: null,
      siteName: configKey('site.name')?.default,
      logoUrl: configKey('site.logo_url')?.default,
      faviconUrl: configKey('site.favicon_url')?.default,
      colors: configKey('site.brand_colors')?.default,
    });
    expect(BrandPresentationSchema.parse(CORE_STOREFRONT)).toEqual(CORE_STOREFRONT);
  });
});

describe('brandColorsDrawn', () => {
  it('keeps #rrggbb under a token name, lower-cased', () => {
    expect(brandColorsDrawn({ brand: '#FF5A1F', 'brand-foreground': '#101010' })).toEqual({
      brand: '#ff5a1f',
      'brand-foreground': '#101010',
    });
    expect(brandColorsDrawn({})).toEqual({});
  });

  it.each([
    ['brand', 'red'],
    ['brand', '#fff'],
    ['brand', '#ff5a1f; background:url(x)'],
    ['brand', '#ff5a1f}'],
    ['brand;color', '#ff5a1f'],
    ['Brand', '#ff5a1f'],
    ['', '#ff5a1f'],
  ])('drops %s = %s', (token, colour) => {
    expect(brandColorsDrawn({ [token]: colour, surface: '#000000' })).toEqual({
      surface: '#000000',
    });
  });

  it('drops a value that is not a string', () => {
    expect(brandColorsDrawn({ brand: 7, surface: null })).toEqual({});
  });

  it('keeps exactly what the catalogue schema accepts, for any map', () => {
    const schema = configKey('site.brand_colors')?.schema;
    fc.assert(
      fc.property(
        fc.dictionary(
          fc.oneof(fc.stringMatching(/^[a-z0-9-]{1,8}$/u), fc.string({ maxLength: 6 })),
          fc.oneof(fc.stringMatching(/^#[0-9a-fA-F]{6}$/u), fc.string({ maxLength: 8 })),
        ),
        (colors) => {
          const drawn = brandColorsDrawn(colors);
          for (const [token, colour] of Object.entries(colors)) {
            const one = schema?.safeParse({ [token]: colour.toLowerCase() }).success === true;
            expect(Object.hasOwn(drawn, token)).toBe(one);
          }
        },
      ),
    );
  });
});

describe('httpOriginOf', () => {
  it.each([
    ['https://cdn.jeiger.example/media-public', 'https://cdn.jeiger.example'],
    ['HTTPS://CDN.Jeiger.Example/x', 'https://cdn.jeiger.example'],
    ['https://cdn.jeiger.example:443/x', 'https://cdn.jeiger.example'],
    ['http://127.0.0.1:9000/media-public', 'http://127.0.0.1:9000'],
    ['http://127.0.0.1:80', 'http://127.0.0.1'],
    ['https://cdn.jeiger.example?x=1', 'https://cdn.jeiger.example'],
    ['http://[::1]:9000/a', 'http://[::1]:9000'],
  ])('%s → %s', (address, origin) => {
    expect(httpOriginOf(address)).toBe(origin);
  });

  it.each([
    'javascript:alert(1)',
    'data:image/svg+xml,<svg/>',
    '/logo.svg',
    'ftp://cdn.jeiger.example/x',
    'https://',
    'https://user@cdn.jeiger.example/x',
    'https://cdn.jeiger.example\\@evil.example/x',
    ' https://cdn.jeiger.example/x',
    'https://cdn.jeiger.example/x y',
    'https://cdn.jeiger.example:/x',
    'https://cdn.jeiger.example:99999/x',
    'https://:443/x',
    '',
  ])('refuses %s', (address) => {
    expect(httpOriginOf(address)).toBeNull();
  });

  it.each(['https://cdn%2ejeiger.example/x', 'https://cdn.jéiger.example/x'])(
    'refuses an escaped or non-ASCII host: %s',
    (address) => {
      expect(httpOriginOf(address)).toBeNull();
    },
  );
});

describe('brandAssetSrc: a logo or favicon only from the CDN origin', () => {
  const CDN = 'https://cdn.jeiger.example/media-public';

  it('draws an address on the CDN origin, whatever its path', () => {
    expect(brandAssetSrc('https://cdn.jeiger.example/brands/nw/logo.svg', CDN)).toBe(
      'https://cdn.jeiger.example/brands/nw/logo.svg',
    );
    expect(brandAssetSrc('https://CDN.jeiger.example:443/logo.png', CDN)).toBe(
      'https://CDN.jeiger.example:443/logo.png',
    );
  });

  it.each([
    [null, CDN],
    ['', CDN],
    ['https://evil.example/logo.svg', CDN],
    ['http://cdn.jeiger.example/logo.svg', CDN],
    ['https://cdn.jeiger.example:8443/logo.svg', CDN],
    ['https://cdn.jeiger.example@evil.example/logo.svg', CDN],
    ['https://cdn.jeiger.example\\@evil.example/logo.svg', CDN],
    ['javascript:alert(1)', CDN],
    ['data:image/svg+xml,<svg/>', CDN],
    ['/logo.svg', CDN],
    ['https://cdn.jeiger.example/logo.svg', ''],
    ['https://cdn.jeiger.example/logo.svg', 'not a url'],
  ])('refuses %s against %s', (address, cdn) => {
    expect(brandAssetSrc(address, cdn)).toBeNull();
  });

  it('refuses a host ending in a number that is not an IPv4 address (seed -170284238)', () => {
    // WHATWG parses `evil.example127.1` as IPv4 and refuses it; the reader had
    // admitted it as a name, so an address no browser can load was "on the CDN".
    for (const host of [
      'evil.example127.1',
      'x.1',
      'a.0x1f',
      'a.1.',
      '256.0.0.1',
      '127.1',
      '010.0.0.1',
    ]) {
      expect(brandAssetSrc(`https://${host}/a`, `https://${host}/`)).toBeNull();
    }
    expect(brandAssetSrc('https://10.0.0.1/a', 'https://10.0.0.1/')).toBe('https://10.0.0.1/a');
    expect(brandAssetSrc('https://cdn.1x/a', 'https://cdn.1x/')).toBe('https://cdn.1x/a');
  });

  it('refuses a bracketed host that is not exactly an IPv6 address (seed -438170936)', () => {
    for (const host of [
      '[::1]x',
      '[::1][::1]',
      'a[b]',
      '[1:2]',
      '[1::2::3]',
      '[::ffff:1.2.3.4]',
      '[12345::1]',
    ]) {
      expect(brandAssetSrc(`https://${host}/a`, `https://${host}/`)).toBeNull();
    }
    for (const host of ['[::1]', '[2001:db8::1]', '[1:2:3:4:5:6:7:8]']) {
      expect(brandAssetSrc(`https://${host}/a`, `https://${host}/`)).toBe(`https://${host}/a`);
    }
  });

  it("admits an address only where WHATWG's parser puts it on the CDN's origin", () => {
    const piece = fc.constantFrom(
      'cdn.jeiger.example',
      'CDN.jeiger.example',
      'evil.example',
      '127.0.0.1',
      '127.1',
      '[::1]',
      ':',
      ':443',
      ':80',
      ':0443',
      ':9000',
      '@',
      '/',
      '\\',
      '?',
      '#',
      '%2e',
      ' ',
      '.',
      'x',
    );
    const address = fc
      .tuple(
        fc.constantFrom('https://', 'http://', 'HTTP://', 'https:/', 'blob:https://', ''),
        fc.array(piece, { maxLength: 6 }),
      )
      .map(([scheme, pieces]) => `${scheme}${pieces.join('')}`);
    fc.assert(
      fc.property(address, address, (asset, cdn) => {
        if (brandAssetSrc(asset, cdn) === null) return;
        expect(new URL(asset).origin).toBe(new URL(cdn).origin);
      }),
      { numRuns: 5000 },
    );
    // The property is not vacuous: the CDN's own addresses are admitted.
    expect(brandAssetSrc('http://127.0.0.1:9000/a', 'http://127.0.0.1:9000/media-public')).toBe(
      'http://127.0.0.1:9000/a',
    );
  });
});
