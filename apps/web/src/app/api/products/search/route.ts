/**
 * `GET /api/products/search` — the Theme picker's search box (`EVT-5`: "search
 * box + '+' to add more"), relayed to the public `GET /products/search`.
 *
 * Read-only and anonymous, like `/api/venues`; the query is re-parsed with
 * `ProductSearchQuerySchema` and the answer with `ProductSearchResultSchema`.
 */

import { NextResponse } from 'next/server';
import { ProductSearchQuerySchema, ProductSearchResultSchema } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom, unguarded } from '@/lib/server/bff';

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const incoming = new URL(request.url).searchParams;
    const raw: Record<string, unknown> = {};
    for (const key of ['q', 'businessId', 'categoryId']) {
      const value = incoming.get(key);
      if (value !== null && value.length > 0) raw[key] = value;
    }
    const limit = incoming.get('limit');
    if (limit !== null) raw['limit'] = Number(limit);

    const parsed = ProductSearchQuerySchema.safeParse(raw);
    if (!parsed.success) {
      return errorResponse(
        new ApiError(400, {
          code: 'validation_failed',
          message: 'That product search could not be read.',
          fieldErrors: [],
        }),
      );
    }

    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed.data)) {
      if (value !== undefined && !Array.isArray(value)) params.set(key, String(value));
    }
    const result = ProductSearchResultSchema.parse(
      await apiFetch<unknown>({
        path: `/products/search?${params.toString()}`,
        forward: forwardedFrom(request),
      }),
    );
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } });
  });
}
