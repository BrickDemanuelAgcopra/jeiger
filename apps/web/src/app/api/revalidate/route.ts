/**
 * `POST /api/revalidate` — where a CMS publish reaches this pod (P90b · `CMS-1`;
 * ADR-116 §4, PRD §12 q732).
 *
 * `"use cache"` lives in each Next server's memory, so after a publish commits
 * `api-worker` resolves `CMS_REVALIDATE_URL`'s host to **every** web pod (a
 * headless Service answers one address per pod) and POSTs the document's tags
 * — `cmsCacheTagsFor(type, key)` — to each. This handler expires them here.
 *
 * ## Four checks, in the order that costs least
 *
 * 1. **No secret configured → 503, every time.** An unset key is "this pod
 *    takes no pushes", never "this pod takes unsigned ones" (P58's shared
 *    service secret rule). The sender's job then fails and retries, which is
 *    how a misconfigured fleet shows up rather than silently serving stale
 *    pages.
 * 2. **A bounded body.** A real push is a few hundred bytes.
 * 3. **The signature**, over the exact bytes received and within the tolerance
 *    (`verifyCmsRevalidation`, constant time). Anything on the cluster network
 *    can reach this route; only the holder of the key can make it do anything.
 * 4. **The shape**: `CmsRevalidationRequestSchema` admits `cms:`-prefixed tags
 *    only, so even a valid signature cannot expire a cache the CMS does not own.
 *
 * ## `{ expire: 0 }`, not `'max'`
 *
 * `'max'` is stale-while-revalidate: the next reader after a publish would
 * still get the old text while the new one loads. For a legal document that
 * somebody is about to accept, the stale copy is the wrong one to show, so the
 * entry is expired outright and the next read blocks on the API — one read per
 * tag per pod, paid once. This is the route-handler form Next documents for a
 * webhook, where `updateTag` is not available.
 *
 * ## The Node runtime, by default rather than by declaration
 *
 * `verifyCmsRevalidation` runs on `node:crypto`. Node is the default (and,
 * with Edge deprecated, the only) runtime for a route handler, and
 * `export const runtime` is refused by `next build` under `cacheComponents`
 * ("not compatible"), so the file declares nothing.
 *
 * `/api` is unguarded in `proxy.ts`, so there is no session and no CSRF check
 * here and there cannot be: the caller is a worker, and the signature is its
 * whole credential.
 */

import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { CMS_SIGNATURE_HEADER, CmsRevalidationRequestSchema } from '@jeiger/contracts';
import { verifyCmsRevalidation } from '@jeiger/contracts/cms-crypto';

import { cmsRevalidateSecret } from '@/lib/server/env';

/** Fifty tags of 256 characters is the schema's ceiling; this is comfortably above it. */
const MAX_REVALIDATE_BODY_BYTES = 16_384;

export async function POST(request: Request): Promise<NextResponse> {
  const secret = cmsRevalidateSecret();
  if (secret === undefined) return answer(503, { error: 'not_configured' });

  const declared = Number(request.headers.get('content-length') ?? '0');
  if (declared > MAX_REVALIDATE_BODY_BYTES) return answer(413, { error: 'too_large' });

  let body: string;
  try {
    body = await request.text();
  } catch {
    return answer(400, { error: 'unreadable' });
  }
  if (Buffer.byteLength(body, 'utf8') > MAX_REVALIDATE_BODY_BYTES) {
    return answer(413, { error: 'too_large' });
  }

  if (!verifyCmsRevalidation(secret, body, request.headers.get(CMS_SIGNATURE_HEADER), new Date())) {
    return answer(401, { error: 'bad_signature' });
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body);
  } catch {
    return answer(400, { error: 'not_json' });
  }
  const parsed = CmsRevalidationRequestSchema.safeParse(payload);
  if (!parsed.success) return answer(400, { error: 'invalid_tags' });

  const tags = [...new Set(parsed.data.tags)];
  for (const tag of tags) revalidateTag(tag, { expire: 0 });

  return answer(200, { revalidated: tags });
}

function answer(status: number, body: Record<string, unknown>): NextResponse {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
