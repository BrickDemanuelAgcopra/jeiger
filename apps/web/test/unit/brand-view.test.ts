// @vitest-environment node
/**
 * Brand-aware rendering (TASK-107g · `MON-4`; ADR-011 §2).
 *
 * Pinned here:
 *
 * - **the host reaches the API** — both forwarders read it, the client sends it
 *   as `X-Forwarded-Host` (the header the API's `request.hostname` honours from
 *   its one trusted hop), and only a name that could be a brand's domain is
 *   sent, in the form `brand_domains` stores;
 * - **every per-request call forwards** — `src/app` and `src/components` too,
 *   not only the actions and reads `edge-forwarding.test.ts` sweeps: a call
 *   that does not is a core request, which refuses a brand account's session;
 * - **a cached read whose answer depends on the storefront is keyed on it** —
 *   the look, the flags and the sign-in providers take the host as an argument
 *   and forward only that, and no cached scope reads `headers()` (Next 16.4
 *   fails the render even when that error is caught);
 * - **only the catalogue's shape becomes a style**, and a logo or favicon only
 *   from the CDN's origin;
 * - **a failed `GET /brand` draws the core**, and is not cached.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { normalizeBrandHostname } from '@jeiger/contracts';

const state = vi.hoisted(() => ({
  tags: [] as string[],
  lifetimes: [] as string[],
  inbound: new Map<string, string>(),
  calls: [] as { path: string; forward: unknown }[],
  answer: (_path: string): unknown => ({}),
}));

vi.mock('next/cache', () => ({
  cacheTag: (...tags: string[]) => {
    state.tags.push(...tags);
  },
  cacheLife: (profile: string) => {
    state.lifetimes.push(profile);
  },
}));
vi.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => state.inbound.get(name) ?? null }),
}));
vi.mock('@/lib/server/env', () => ({
  serverEnv: () => ({ API_INTERNAL_URL: 'http://api.test' }),
  apiBaseUrl: () => 'http://api.test/api/v1',
}));

const view = await import('@/lib/brand-view');
const client = await import('@/lib/server/api-client');
const bff = await import('@/lib/server/bff');

const SRC = join(import.meta.dirname, '../../src');

describe('brandHostOf: the Host header as a brand domain is stored', () => {
  it.each([
    ['shop.northwind.example', 'shop.northwind.example'],
    ['Shop.Northwind.Example:443', 'shop.northwind.example'],
    ['northwind-e2e.localhost:3000', 'northwind-e2e.localhost'],
    ['  shop.example.com  ', 'shop.example.com'],
  ])('%s → %s', (header, host) => {
    expect(view.brandHostOf(header)).toBe(host);
  });

  it.each([
    [null],
    [undefined],
    [''],
    ['localhost:3000'],
    ['127.0.0.1:3000'],
    ['[::1]:3000'],
    ['shop.example.com:http'],
    ['shop.example.com:123456'],
    ['shop..example.com'],
    ['shop.example.com/path'],
    ['-shop.example.com'],
  ])('%s is no brand domain', (header) => {
    expect(view.brandHostOf(header)).toBeNull();
  });

  it('answers only what contracts would store, over generated headers', () => {
    const labels = ['a', 'shop', 'x-1', 'EXAMPLE', '9', 'b-', '', 'localhost', '1'];
    for (const first of labels)
      for (const second of labels)
        for (const port of ['', ':3000', ':', ':x']) {
          const host = view.brandHostOf(`${first}.${second}${port}`);
          if (host !== null) {
            expect(normalizeBrandHostname(host)).toBe(host);
            expect(host).toBe(`${first}.${second}`.toLowerCase());
          }
        }
  });
});

describe('the host reaches the API', () => {
  beforeEach(() => {
    state.inbound.clear();
  });

  it('forwardedFrom(request) carries the Host as a brand host, and none for localhost', () => {
    const on = new Request('http://x/', { headers: { host: 'Shop.Example.com:3000' } });
    expect(bff.forwardedFrom(on).host).toBe('shop.example.com');
    const local = new Request('http://x/', { headers: { host: 'localhost:3000' } });
    expect(bff.forwardedFrom(local)).not.toHaveProperty('host');
  });

  it('forwardedFromHeaders() and requestBrandHost() read the same header', async () => {
    state.inbound.set('host', 'northwind-e2e.localhost:3000');
    expect((await bff.forwardedFromHeaders()).host).toBe('northwind-e2e.localhost');
    expect(await bff.requestBrandHost()).toBe('northwind-e2e.localhost');
    state.inbound.set('host', '127.0.0.1:3000');
    expect(await bff.forwardedFromHeaders()).not.toHaveProperty('host');
    expect(await bff.requestBrandHost()).toBeNull();
  });

  it('hostForward forwards the host and nothing of the visitor', () => {
    expect(bff.hostForward('shop.example.com')).toEqual({ host: 'shop.example.com' });
    expect(bff.hostForward(null)).toBeUndefined();
  });

  it('the client sends it as X-Forwarded-Host, and nothing without one', async () => {
    const sent: Headers[] = [];
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      sent.push(new Headers(init.headers));
      return new Response('{}', { status: 200 });
    });
    try {
      await client.apiFetch({ path: '/brand', forward: { host: 'shop.example.com' } });
      await client.apiFetch({ path: '/brand', forward: { userAgent: 'ua' } });
      await client.apiFetch({ path: '/brand' });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(sent.map((headers) => headers.get('x-forwarded-host'))).toEqual([
      'shop.example.com',
      null,
      null,
    ]);
    // Never the brand header: which hostnames are a brand's is the API's to say.
    expect(sent.every((headers) => !headers.has('x-jeiger-brand'))).toBe(true);
  });
});

/* ------------------------------------------------------------- the sweeps */

/** The source with its comments blanked, so a comment decides nothing. */
function withoutComments(source: string): string {
  return source.replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, (comment) =>
    ' '.repeat(comment.length),
  );
}

/** Each API call's request object: from `({` to its matching `})`. */
function requestObjects(code: string): { body: string; at: number }[] {
  const found: { body: string; at: number }[] = [];
  for (const match of code.matchAll(/\b(?:apiFetch|rawApiFetch)(?:<[^()]*?>)?\(\{/gu)) {
    let depth = 1;
    let index = (match.index ?? 0) + match[0].length;
    const start = index;
    while (depth > 0 && index < code.length) {
      if (code[index] === '{') depth += 1;
      if (code[index] === '}') depth -= 1;
      index += 1;
    }
    found.push({ body: code.slice(start, index), at: match.index ?? 0 });
  }
  return found;
}

/** The `function` a position sits in: from the nearest keyword before it to the next. */
function functionAround(code: string, at: number): string {
  const start = code.lastIndexOf('function', at);
  const ends = ['\nfunction', '\nasync function', '\nexport', '\nconst']
    .map((marker) => code.indexOf(marker, at))
    .filter((index) => index >= 0);
  return code.slice(Math.max(start, 0), ends.length === 0 ? code.length : Math.min(...ends));
}

function sourcesUnder(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return sourcesUnder(path);
    return /\.tsx?$/u.test(name) ? [path] : [];
  });
}

describe('every per-request call outside actions and lib/server forwards', () => {
  const files = [...sourcesUnder(join(SRC, 'app')), ...sourcesUnder(join(SRC, 'components'))];

  it('finds the route handlers and pages that call the API', () => {
    const calling = files.filter((file) => requestObjects(readFileSync(file, 'utf8')).length > 0);
    expect(calling.length).toBeGreaterThan(20);
  });

  it.each(files.map((file) => [file.slice(SRC.length + 1)]))('%s', (relative) => {
    const code = withoutComments(readFileSync(join(SRC, relative), 'utf8'));
    const missing = requestObjects(code)
      .filter((call) => !/\bforward\b/u.test(call.body))
      .map((call) => call.body.slice(0, 100).replaceAll(/\s+/gu, ' '));
    expect(missing, `${relative}: a call to the API without \`forward\``).toEqual([]);
  });
});

describe('"use cache" scopes and the storefront', () => {
  const server = sourcesUnder(join(SRC, 'lib/server'));
  const cachedScopes = server.flatMap((file) => {
    const code = withoutComments(readFileSync(file, 'utf8'));
    return [...code.matchAll(/['"]use cache['"]/gu)].map((match) => ({
      file: file.slice(SRC.length + 1),
      scope: functionAround(code, match.index ?? 0),
    }));
  });

  it('finds the cached scopes', () => {
    expect(cachedScopes.length).toBeGreaterThan(15);
  });

  it('no cached scope reads the request', () => {
    for (const { file, scope } of cachedScopes) {
      expect(scope, file).not.toMatch(
        /\bheaders\(\)|forwardedFromHeaders|requestBrandHost|cookies\(\)/u,
      );
    }
  });

  it('a cached scope that forwards anything forwards only the host argument it is keyed on', () => {
    for (const { file, scope } of cachedScopes) {
      for (const { body } of requestObjects(scope)) {
        const forward = /\bforward\s*:\s*([^,}]+)/u.exec(body)?.[1]?.trim();
        if (forward === undefined) continue;
        // cms.ts forwards the country it is keyed on (TASK-090b's rule).
        if (/\bgeo\b|country/u.test(forward)) continue;
        expect(forward, file).toBe('hostForward(host)');
        expect(scope, file).toMatch(/^function \w+\(host: string \| null\)/u);
      }
    }
  });

  it('the storefront, the flags, the sign-in providers and the sign-up pictures are keyed on the host', () => {
    const keyed = new Set(
      cachedScopes
        .filter(({ scope }) => scope.includes('hostForward(host)'))
        .map(({ scope }) => /^function (\w+)/u.exec(scope)?.[1]),
    );
    expect([...keyed].sort()).toEqual([
      'oauthProvidersOn',
      'publicFlagsOn',
      'showcaseOn',
      'storefrontOn',
    ]);
  });
});

/* ---------------------------------------------------------- what is drawn */

describe('brandThemeStyle: only the catalogue shape becomes a style', () => {
  it('keeps #rrggbb under a token name, lower-cased, as --jeiger-*', () => {
    expect(view.brandThemeStyle({ brand: '#FF5A1F', 'brand-foreground': '#101010' })).toEqual({
      '--jeiger-brand': '#ff5a1f',
      '--jeiger-brand-foreground': '#101010',
    });
    expect(view.brandThemeStyle({})).toEqual({});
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
    expect(view.brandThemeStyle({ [token]: colour, surface: '#000000' })).toEqual({
      '--jeiger-surface': '#000000',
    });
  });

  it('drops a value that is not a string', () => {
    expect(view.brandThemeStyle({ brand: 7 as unknown as string })).toEqual({});
  });
});

describe('brandAssetSrc: a logo or favicon only from the CDN origin', () => {
  const CDN = 'https://cdn.jeiger.example/media-public';

  it('draws an address on the CDN origin, whatever its path', () => {
    expect(view.brandAssetSrc('https://cdn.jeiger.example/brands/nw/logo.svg', CDN)).toBe(
      'https://cdn.jeiger.example/brands/nw/logo.svg',
    );
  });

  it.each([
    [null, CDN],
    ['', CDN],
    ['https://evil.example/logo.svg', CDN],
    ['http://cdn.jeiger.example/logo.svg', CDN],
    ['https://cdn.jeiger.example:8443/logo.svg', CDN],
    ['javascript:alert(1)', CDN],
    ['data:image/svg+xml,<svg/>', CDN],
    ['/logo.svg', CDN],
    ['https://cdn.jeiger.example/logo.svg', ''],
    ['https://cdn.jeiger.example/logo.svg', 'not a url'],
  ])('%s against %s is not drawn', (address, cdn) => {
    expect(view.brandAssetSrc(address, cdn)).toBeNull();
  });
});

describe('storefront(): GET /brand for this host', () => {
  vi.doMock('@/lib/server/api-client', async () => {
    const actual =
      await vi.importActual<typeof import('@/lib/server/api-client')>('@/lib/server/api-client');
    return {
      ...actual,
      apiFetch: async (request: { path: string; forward?: unknown }) => {
        state.calls.push({ path: request.path, forward: request.forward });
        const answer = state.answer(request.path);
        if (answer instanceof Error) throw answer;
        return answer;
      },
    };
  });

  const NORTHWIND = {
    brand: { slug: 'northwind', name: 'Northwind' },
    siteName: 'Northwind Market',
    logoUrl: null,
    faviconUrl: 'https://cdn.jeiger.example/nw.ico',
    colors: { brand: '#0b6e4f' },
  };

  beforeEach(() => {
    vi.resetModules();
    state.calls.length = 0;
    state.tags.length = 0;
    state.lifetimes.length = 0;
    state.inbound.clear();
  });

  it('asks for this host, tagged and for minutes, and answers the parsed presentation', async () => {
    state.inbound.set('host', 'northwind-e2e.localhost:3000');
    state.answer = () => NORTHWIND;
    const { storefront } = await import('@/lib/server/brand');
    const { CACHE_TAGS } = await import('@/lib/server/cached');
    expect(await storefront()).toEqual(NORTHWIND);
    expect(state.calls).toEqual([{ path: '/brand', forward: { host: 'northwind-e2e.localhost' } }]);
    expect(state.tags).toEqual([CACHE_TAGS.storefront]);
    expect(state.lifetimes).toEqual(['minutes']);
  });

  it('on localhost it forwards nothing: the core', async () => {
    state.inbound.set('host', 'localhost:3000');
    state.answer = () => ({ ...NORTHWIND, brand: null, siteName: 'JEIGER', colors: {} });
    const { storefront } = await import('@/lib/server/brand');
    expect((await storefront()).brand).toBeNull();
    expect(state.calls[0]?.forward).toBeUndefined();
  });

  it.each([
    [
      'an unreachable API',
      new client.ApiError(503, { code: 'service_unavailable', message: '', fieldErrors: [] }),
    ],
    ['an answer the contract does not know', { ...NORTHWIND, tenant: 'x' }],
    ['an answer missing a field', { brand: null, siteName: 'X' }],
  ])('%s draws the core as the catalogue ships it', async (_label, answer) => {
    state.inbound.set('host', 'shop.example.com');
    state.answer = () => answer;
    const { storefront } = await import('@/lib/server/brand');
    expect(await storefront()).toEqual(view.CORE_STOREFRONT);
  });

  it("the core fallback is the catalogue's default site name", async () => {
    const { configKey } = await import('@jeiger/contracts');
    expect(view.CORE_STOREFRONT.siteName).toBe(configKey('site.name')?.default);
    expect(configKey('site.logo_url')?.default).toBeNull();
    expect(configKey('site.favicon_url')?.default).toBeNull();
    expect(configKey('site.brand_colors')?.default).toEqual({});
  });
});
