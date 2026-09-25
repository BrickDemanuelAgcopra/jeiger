// @vitest-environment node
/**
 * `POST /api/revalidate` — the receiving end of the CMS's publish push
 * (P90b · `CMS-1`; ADR-116 §4, PRD §12 q732).
 *
 * Signed by the real `signCmsRevalidation` (the function `api-worker` calls)
 * and carrying the real `cmsCacheTagsFor` output, so a drift between sender
 * and receiver in either the signature or the tag vocabulary fails here.
 * `revalidateTag` is the one thing replaced: it needs a Next request store.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CMS_DOCUMENT_TYPES,
  CMS_SIGNATURE_HEADER,
  cmsCacheTag,
  cmsCacheTagsFor,
  type CmsDocumentType,
} from '@jeiger/contracts';
import { signCmsRevalidation } from '@jeiger/contracts/cms-crypto';

const revalidated = vi.hoisted(() => [] as { tag: string; profile: unknown }[]);
vi.mock('next/cache', () => ({
  revalidateTag: (tag: string, profile: unknown) => {
    revalidated.push({ tag, profile });
  },
}));

const { POST } = await import('@/app/api/revalidate/route');

const SECRET = 'a'.repeat(24) + 'revalidation-secret-for-tests';

function push(
  body: string,
  options: { secret?: string; at?: Date; header?: string | null } = {},
): Request {
  const signature =
    options.header === undefined
      ? signCmsRevalidation(options.secret ?? SECRET, body, options.at ?? new Date())
      : options.header;
  return new Request('http://web-consumer-pods:3000/api/revalidate', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(signature === null ? {} : { [CMS_SIGNATURE_HEADER]: signature }),
    },
    body,
  });
}

const KEY_FOR: Readonly<Record<CmsDocumentType, string>> = {
  page: 'about',
  legal: 'terms',
  home_section: 'summer-hero',
  nav_menu: 'web',
  announcement: 'maintenance',
  seo: '/',
};

beforeEach(() => {
  revalidated.length = 0;
  vi.stubEnv('CMS_REVALIDATE_SECRET', SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('POST /api/revalidate', () => {
  it.each(CMS_DOCUMENT_TYPES)(
    'expires every tag the API sends for a %s, immediately',
    async (type) => {
      const tags = cmsCacheTagsFor(type, KEY_FOR[type]);
      const response = await POST(push(JSON.stringify({ tags })));

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ revalidated: tags });
      // `{ expire: 0 }`: the next reader blocks on fresh data rather than
      // being served the replaced text once more.
      expect(revalidated).toEqual(tags.map((tag) => ({ tag, profile: { expire: 0 } })));
    },
  );

  it('expires a tag sent twice once', async () => {
    const tag = cmsCacheTag.page('about');
    const response = await POST(push(JSON.stringify({ tags: [tag, tag] })));
    expect(response.status).toBe(200);
    expect(revalidated).toHaveLength(1);
  });

  it('refuses every push when no secret is configured, rather than accepting unsigned ones', async () => {
    vi.stubEnv('CMS_REVALIDATE_SECRET', '');
    const response = await POST(push(JSON.stringify({ tags: [cmsCacheTag.home] })));
    expect(response.status).toBe(503);
    expect(revalidated).toEqual([]);
  });

  it('treats a secret too short to be the HMAC key as unset', async () => {
    vi.stubEnv('CMS_REVALIDATE_SECRET', 'short');
    const body = JSON.stringify({ tags: [cmsCacheTag.home] });
    const response = await POST(push(body, { secret: 'short' }));
    expect(response.status).toBe(503);
    expect(revalidated).toEqual([]);
  });

  it.each([
    ['no signature', { header: null }],
    ['a signature by another key', { secret: 'b'.repeat(40) }],
    ['a signature older than the tolerance', { at: new Date(Date.now() - 10 * 60_000) }],
    ['garbage', { header: 't=1,v1=zz' }],
  ] as const)('refuses %s', async (_label, options) => {
    const response = await POST(push(JSON.stringify({ tags: [cmsCacheTag.home] }), options));
    expect(response.status).toBe(401);
    expect(revalidated).toEqual([]);
  });

  it('refuses a body that is not the bytes that were signed', async () => {
    const signed = JSON.stringify({ tags: [cmsCacheTag.home] });
    const request = new Request('http://web/api/revalidate', {
      method: 'POST',
      headers: { [CMS_SIGNATURE_HEADER]: signCmsRevalidation(SECRET, signed, new Date()) },
      body: JSON.stringify({ tags: [cmsCacheTag.seo] }),
    });
    expect((await POST(request)).status).toBe(401);
    expect(revalidated).toEqual([]);
  });

  it('refuses a validly signed tag the CMS does not own', async () => {
    // A leaked key still cannot expire the media or flag caches.
    const response = await POST(push(JSON.stringify({ tags: ['public-flags'] })));
    expect(response.status).toBe(400);
    expect(revalidated).toEqual([]);
  });

  it('refuses a validly signed body that is not JSON', async () => {
    expect((await POST(push('tags=cms:home'))).status).toBe(400);
  });

  it('refuses an oversized body before verifying anything', async () => {
    const body = JSON.stringify({ tags: [cmsCacheTag.home], pad: 'x'.repeat(20_000) });
    expect((await POST(push(body))).status).toBe(413);
    expect(revalidated).toEqual([]);
  });
});
