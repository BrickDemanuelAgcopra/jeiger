import 'server-only';

/**
 * The storefront this request is on (TASK-107g · `MON-4`): `GET /brand`, keyed
 * on the host the visitor addressed.
 *
 * `GET /brand` is public and its answer is the same for everybody on one
 * hostname — the brand's name and its four theme settings, or the core's — so
 * it is a `"use cache"` read keyed on that hostname and nothing else (the
 * TASK-090b rule: a cached read is keyed on every fact its answer depends on,
 * read outside the scope and passed in). `minutes`, for `cachedPublicFlags`'
 * reason: an operator who saves a colour expects to see it soon, and the API's
 * own directory snapshot already holds a brand for up to five minutes.
 *
 * Any failure **throws out of the scope**, so nothing is cached, and the caller
 * draws the core as the catalogue ships it (`CORE_STOREFRONT`) — never a guess
 * at a brand's look. A page must not fail because its paint could not be read.
 */

import { cache } from 'react';
import { cacheLife, cacheTag } from 'next/cache';
import { BrandPresentationSchema } from '@jeiger/contracts';

import { CORE_STOREFRONT, type Storefront } from '@/lib/brand-view';
import { apiFetch } from '@/lib/server/api-client';
import { hostForward, requestBrandHost } from '@/lib/server/bff';
import { CACHE_TAGS } from '@/lib/server/cached';

async function storefrontOn(host: string | null): Promise<Storefront> {
  'use cache';
  cacheLife('minutes');
  cacheTag(CACHE_TAGS.storefront);

  // Parsed, never cast: a field the contract does not know is a client and an
  // API that disagree, and drawing half of it would hide that (TASK-100j).
  return BrandPresentationSchema.parse(
    await apiFetch<unknown>({ path: '/brand', forward: hostForward(host) }),
  );
}

/**
 * This request's storefront, once per render: the root layout's metadata, the
 * document and the route group's header all ask for it.
 */
export const storefront = cache(async (): Promise<Storefront> => {
  try {
    return await storefrontOn(await requestBrandHost());
  } catch {
    return CORE_STOREFRONT;
  }
});
