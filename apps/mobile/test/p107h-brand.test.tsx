/**
 * A white-label brand's build and runtime theme on the phone (TASK-107h ·
 * `MON-4`; ADR-011 §2, ADR-170 §2).
 *
 * - **The build's brand** is `EXPO_PUBLIC_BRAND`, the shape of contracts'
 *   `BrandIdSchema`, and absent in JEIGER's own app.
 * - **Every API call names it**: `rawFetch` (so `api`, `apiCredential`,
 *   `fetchJson`, `fetchVoid`) and the entitlement client's own `fetch` send
 *   `x-jeiger-brand`; the core's app sends none; and no other module calls
 *   `fetch` — a call that skipped the header would be answered as the core,
 *   and a brand account's token is refused there.
 * - **The storefront** is `GET /brand` without a session, parsed, its colours
 *   and logo judged by contracts' rules, any failure the core.
 * - **The root** paints the colours on the theme, re-reads on foreground, and
 *   the header draws the logo or the name's wordmark.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

import { act, render, screen } from '@testing-library/react-native';
import { AppState, Text, type AppStateStatus } from 'react-native';
import { BRAND_HEADER, BrandIdSchema } from '@jeiger/contracts';
import { mobileEnvSchema } from '@jeiger/config/env.schema';
import { makeTheme, useTheme } from '@jeiger/ui-native';

import { BrandMark, StorefrontProvider, useStorefront } from '@/components/brand/Storefront';
import {
  CORE_STOREFRONT_VIEW,
  STOREFRONT_TIMEOUT_MS,
  readStorefront,
  sameStorefront,
  storefrontViewOf,
  type StorefrontView,
} from '@/lib/api/brand';
import { rawFetch, storefrontHeaders } from '@/lib/api/http';
import { buildBrand } from '@/lib/env';

const BASE_ENV = {
  NODE_ENV: 'test',
  EXPO_PUBLIC_API_URL: 'http://api.jeiger.test',
  EXPO_PUBLIC_SITE_URL: 'https://jeiger.test',
  EXPO_PUBLIC_COLYSEUS_URL: 'ws://game.jeiger.test',
  EXPO_PUBLIC_CDN_URL: 'http://cdn.jeiger.test',
};

interface Sent {
  readonly url: string;
  readonly headers: Record<string, string>;
}

/** A `fetch` that records each request and answers `answer(url)`. */
function recordingFetch(answer: (url: string) => Response = () => json({})): Sent[] {
  const sent: Sent[] = [];
  globalThis.fetch = jest.fn(async (url: unknown, init?: { headers?: unknown }) => {
    sent.push({ url: String(url), headers: { ...(init?.headers as Record<string, string>) } });
    return answer(String(url));
  }) as unknown as typeof fetch;
  return sent;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/** The app's modules loaded afresh with `EXPO_PUBLIC_BRAND` set — env is read at module scope. */
function withBrandBuild<T>(brand: string, load: () => T): T {
  const before = process.env.EXPO_PUBLIC_BRAND;
  process.env.EXPO_PUBLIC_BRAND = brand;
  try {
    let loaded: T | undefined;
    jest.isolateModules(() => {
      loaded = load();
    });
    return loaded as T;
  } finally {
    if (before === undefined) delete process.env.EXPO_PUBLIC_BRAND;
    else process.env.EXPO_PUBLIC_BRAND = before;
  }
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe("the build's brand", () => {
  it("is absent in JEIGER's own app", () => {
    expect(buildBrand()).toBeNull();
    expect(storefrontHeaders()).toEqual({});
  });

  it('is EXPO_PUBLIC_BRAND in a brand build', () => {
    const env = withBrandBuild(
      'northwind',
      () => require('@/lib/env') as typeof import('@/lib/env'),
    );
    expect(env.buildBrand()).toBe('northwind');
  });

  it("accepts exactly contracts' BrandIdSchema", () => {
    const accepts = (brand: string) =>
      mobileEnvSchema.safeParse({ ...BASE_ENV, EXPO_PUBLIC_BRAND: brand }).success;
    for (const brand of ['northwind', 'a', 'nw-2', 'x'.repeat(64)])
      expect(accepts(brand)).toBe(true);
    for (const brand of ['', 'North', '-nw', 'nw_2', 'nw:2', 'x'.repeat(65), ' nw']) {
      expect(accepts(brand)).toBe(false);
    }
    // Every string up to three characters over an alphabet with each class
    // the two rules could disagree on, plus the length bounds.
    const alphabet = ['a', 'z', '0', '9', '-', 'A', '_', ':', ' ', '.', 'é'];
    const samples = [''];
    for (let length = 1; length <= 3; length += 1) {
      for (const prefix of samples.filter((sample) => sample.length === length - 1)) {
        for (const char of alphabet) samples.push(`${prefix}${char}`);
      }
    }
    samples.push('a'.repeat(63), 'a'.repeat(64), 'a'.repeat(65), `${'a'.repeat(63)}-`);
    for (const brand of samples) {
      expect([brand, accepts(brand)]).toEqual([brand, BrandIdSchema.safeParse(brand).success]);
    }
    expect(samples.length).toBeGreaterThan(1000);
  });

  it('refuses a misconfigured brand loudly, naming the variable', () => {
    const env = withBrandBuild(
      'Not A Slug',
      () => require('@/lib/env') as typeof import('@/lib/env'),
    );
    expect(() => env.buildBrand()).toThrow(/EXPO_PUBLIC_BRAND/u);
  });
});

describe('every API call names the storefront', () => {
  it("sends no brand header from JEIGER's own app", async () => {
    const sent = recordingFetch();
    await rawFetch({ path: '/feed/masonry' });
    expect(sent[0]?.headers[BRAND_HEADER]).toBeUndefined();
  });

  it('sends x-jeiger-brand on rawFetch, api and a credential call in a brand build', async () => {
    const sent = recordingFetch(() => json({ ok: true }));
    const { http, client } = withBrandBuild('northwind', () => ({
      http: require('@/lib/api/http') as typeof import('@/lib/api/http'),
      client: require('@/lib/api/client') as typeof import('@/lib/api/client'),
    }));
    const anything = {
      '~standard': { version: 1, vendor: 't', validate: (v: unknown) => ({ value: v }) },
    };
    await http.rawFetch({ path: '/feed/masonry' });
    await http.fetchVoid({ path: '/affiliate-clicks', method: 'POST', body: {} });
    await client.api({ path: '/me' }, anything as never);
    await client.apiCredential(
      { path: '/auth/login', method: 'POST', body: {} },
      anything as never,
    );
    expect(sent).toHaveLength(4);
    for (const request of sent) expect(request.headers[BRAND_HEADER]).toBe('northwind');
  });

  it("sends it on the entitlement client's own fetch", async () => {
    const sent = recordingFetch(() => json({ decisions: {} }));
    const can = withBrandBuild(
      'northwind',
      () => require('@/lib/can') as typeof import('@/lib/can'),
    );
    await can.can('event.create.date');
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]?.url).toContain('/me/can');
    expect(sent[0]?.headers[BRAND_HEADER]).toBe('northwind');
  });

  it('and no other module reaches the network around them', () => {
    const root = join(__dirname, '..');
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (/\.(ts|tsx)$/u.test(name)) files.push(path);
      }
    };
    walk(join(root, 'src'));
    walk(join(root, 'app'));
    const allowed = new Set(['src/lib/api/http.ts', 'src/lib/can.ts']);
    const offenders = files
      .map((path) => relative(root, path).replaceAll('\\', '/'))
      .filter((path) => !allowed.has(path))
      .filter((path) =>
        /\bfetch\s*\(|XMLHttpRequest/u.test(readFileSync(join(root, path), 'utf8')),
      );
    expect(offenders).toEqual([]);
    expect(files.length).toBeGreaterThan(100);
  });
});

const PRESENTATION = {
  brand: { slug: 'northwind', name: 'Northwind Market' },
  siteName: 'Northwind Market',
  logoUrl: 'http://cdn.jeiger.test/brands/nw/logo.png',
  faviconUrl: null,
  colors: { brand: '#0B6E4F', surface: 'red', 'x;y': '#000000' },
};

describe('readStorefront: GET /brand, judged, any failure the core', () => {
  it('asks /brand without a session, bounded, and draws what may be drawn', async () => {
    const sent = recordingFetch(() => json(PRESENTATION));
    const view = await readStorefront();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toBe('http://api.jeiger.test/api/v1/brand');
    expect(sent[0]?.headers['Authorization']).toBeUndefined();
    expect(view).toEqual({
      brand: 'northwind',
      name: 'Northwind Market',
      logoUrl: 'http://cdn.jeiger.test/brands/nw/logo.png',
      colors: { brand: '#0b6e4f' },
    });
    expect(STOREFRONT_TIMEOUT_MS).toBeLessThan(15_000);
  });

  it('draws the name, not a logo off the CDN', () => {
    const view = storefrontViewOf(
      { ...PRESENTATION, logoUrl: 'https://evil.example/logo.png' },
      'http://cdn.jeiger.test',
    );
    expect(view.logoUrl).toBeNull();
    expect(view.name).toBe('Northwind Market');
  });

  it.each([
    [
      'a 400 unknown_brand',
      () => json({ code: 'validation_failed', message: 'x', fieldErrors: [] }, 400),
    ],
    ['a 503', () => json({}, 503)],
    ['an unknown field', () => json({ ...PRESENTATION, extra: 1 })],
    ['a missing field', () => json({ brand: null, siteName: 'X' })],
    ['an HTML page', () => new Response('<html>', { status: 200 })],
  ])('draws the core on %s', async (_name, answer) => {
    recordingFetch(answer);
    expect(await readStorefront()).toEqual(CORE_STOREFRONT_VIEW);
  });

  it('draws the core with no network', async () => {
    globalThis.fetch = jest.fn(async () => {
      throw new TypeError('Network request failed');
    }) as unknown as typeof fetch;
    expect(await readStorefront()).toEqual(CORE_STOREFRONT_VIEW);
  });

  it('the core view is the catalogue core', () => {
    expect(CORE_STOREFRONT_VIEW).toEqual({
      brand: null,
      name: 'JEIGER',
      logoUrl: null,
      colors: {},
    });
  });

  it('sameStorefront compares what is drawn', () => {
    const a: StorefrontView = {
      brand: 'nw',
      name: 'N',
      logoUrl: null,
      colors: { brand: '#000000' },
    };
    expect(sameStorefront(a, { ...a, colors: { brand: '#000000' } })).toBe(true);
    expect(sameStorefront(a, { ...a, colors: { brand: '#000001' } })).toBe(false);
    expect(sameStorefront(a, { ...a, colors: {} })).toBe(false);
    expect(sameStorefront(a, { ...a, colors: { brand: '#000000', surface: '#000000' } })).toBe(
      false,
    );
    expect(sameStorefront(a, { ...a, name: 'M' })).toBe(false);
    expect(sameStorefront(a, { ...a, logoUrl: 'x' })).toBe(false);
    expect(sameStorefront(a, { ...a, brand: null })).toBe(false);
  });
});

function Probe() {
  const theme = useTheme();
  const storefront = useStorefront();
  return (
    <>
      <Text testID="brand-colour">{theme.colors.brand}</Text>
      <Text testID="site-name">{storefront.name}</Text>
    </>
  );
}

const NORTHWIND: StorefrontView = {
  brand: 'northwind',
  name: 'Northwind Market',
  logoUrl: null,
  colors: { brand: '#0b6e4f' },
};

describe('StorefrontProvider', () => {
  it("paints the storefront's colours on the theme and offers it to screens", async () => {
    await render(
      <StorefrontProvider initial={NORTHWIND}>
        <Probe />
      </StorefrontProvider>,
    );
    expect(screen.getByTestId('brand-colour')).toHaveTextContent('#0B6E4F');
    expect(screen.getByTestId('site-name')).toHaveTextContent('Northwind Market');
  });

  it("is the core's look for the core", async () => {
    await render(
      <StorefrontProvider initial={CORE_STOREFRONT_VIEW}>
        <Probe />
      </StorefrontProvider>,
    );
    const colour = screen.getByTestId('brand-colour').props.children as string;
    expect([makeTheme('dark').colors.brand, makeTheme('light').colors.brand]).toContain(colour);
    expect(screen.getByTestId('site-name')).toHaveTextContent('JEIGER');
  });

  it('asks again when the app returns to the foreground', async () => {
    let listener: ((state: AppStateStatus) => void) | undefined;
    jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, handler) => {
      listener = handler as (state: AppStateStatus) => void;
      return { remove: jest.fn() } as never;
    });
    const sent = recordingFetch(() => json({ ...PRESENTATION, logoUrl: null }));
    await render(
      <StorefrontProvider initial={CORE_STOREFRONT_VIEW}>
        <Probe />
      </StorefrontProvider>,
    );
    await act(async () => {
      listener?.('background');
    });
    expect(sent).toHaveLength(0);
    await act(async () => {
      listener?.('active');
    });
    expect(sent).toHaveLength(1);
    expect(screen.getByTestId('site-name')).toHaveTextContent('Northwind Market');
    expect(screen.getByTestId('brand-colour')).toHaveTextContent('#0B6E4F');
  });
});

describe('BrandMark', () => {
  it("draws the name's wordmark tile when there is no logo, hidden from a screen reader", async () => {
    await render(
      <StorefrontProvider initial={NORTHWIND}>
        <BrandMark />
      </StorefrontProvider>,
    );
    const mark = screen.getByTestId('brand-mark', { includeHiddenElements: true });
    expect(mark.props.accessibilityElementsHidden).toBe(true);
    expect(
      screen.getByTestId('brand-mark-wordmark', { includeHiddenElements: true }).props
        .accessibilityLabel,
    ).toBe('Northwind Market');
    expect(screen.getByText('N', { includeHiddenElements: true })).toBeTruthy();
    expect(screen.queryByTestId('brand-mark-logo', { includeHiddenElements: true })).toBeNull();
  });

  it('draws the CDN logo, and the wordmark if it fails to load', async () => {
    const logoUrl = 'http://cdn.jeiger.test/brands/nw/logo.png';
    await render(
      <StorefrontProvider initial={{ ...NORTHWIND, logoUrl }}>
        <BrandMark />
      </StorefrontProvider>,
    );
    const logo = screen.getByTestId('brand-mark-logo', { includeHiddenElements: true });
    expect(logo.props.source).toEqual({ uri: logoUrl });
    await act(async () => {
      logo.props.onError();
    });
    expect(screen.queryByTestId('brand-mark-logo', { includeHiddenElements: true })).toBeNull();
    expect(screen.getByTestId('brand-mark-wordmark', { includeHiddenElements: true })).toBeTruthy();
  });
});
