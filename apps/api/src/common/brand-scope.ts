/**
 * The request's brand, ambient for everything the request does (TASK-107a ·
 * `MON-4`; ADR-011 §2).
 *
 * `BrandContextMiddleware` resolves which white-label brand a request is for
 * and runs the rest of the request inside {@link runInBrand}. Two readers ask
 * {@link currentBrand} when their caller names no brand — `ConfigStore.get`
 * (so every product rule resolves `brand:<slug>` first) and `FlagsService` (so a
 * brand's feature set and brand-targeted flags apply) — which is the whole of
 * "layered on the flag/config `brand:` scopes" without threading a brand
 * through several hundred call sites.
 *
 * `AsyncLocalStorage` follows the request's own promise chain and nothing else:
 * two requests interleaved on one event loop each see their own brand, and work
 * started outside any request (a BullMQ job, a stream consumer, boot) sees
 * none — it is the core unless it names a brand itself. A job that acts **for**
 * a brand passes `brandId` explicitly; it never inherits one by accident.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

interface BrandScope {
  /** The brand's slug — its `brand:<slug>` config scope value. */
  readonly slug: string;
}

const storage = new AsyncLocalStorage<BrandScope>();

/** Run `work` as the given brand's request; `null` runs it as the core. */
export function runInBrand<T>(slug: string | null, work: () => T): T {
  return slug === null ? storage.exit(work) : storage.run({ slug }, work);
}

/** The ambient brand's slug, or `undefined` outside a brand's request. */
export function currentBrand(): string | undefined {
  return storage.getStore()?.slug;
}
