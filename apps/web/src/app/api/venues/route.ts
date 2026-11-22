/**
 * `GET /api/venues` — the event form's venue search (`EVT-4`: "search over
 * venue-capable business profiles"), relayed to `GET /businesses/venues`.
 *
 * Public on the API and read-only here (`unguarded`): no token is needed and
 * none is sent. The query is re-parsed with `VenueSearchQuerySchema` rather
 * than forwarded blind, so a hand-edited parameter becomes a 400 from this
 * origin instead of a probe of the API's validator. With `startsAt` (and the
 * duration and party size the form knows) every result carries P44's
 * availability hint — never a filter: the venue decides each request.
 * `venueTypeId` (TASK-240) is a filter: only venues offering that type.
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { VenueResultSchema, VenueSearchQuerySchema } from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom, unguarded } from '@/lib/server/bff';

const VenuePageSchema = z
  .object({ items: z.array(VenueResultSchema), hasMore: z.boolean() })
  .strict();

const NUMERIC = new Set(['radiusKm', 'minCapacity', 'limit', 'durationMin', 'partySize']);

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const incoming = new URL(request.url).searchParams;
    const raw: Record<string, unknown> = {};
    for (const key of ['q', 'categoryId', 'venueTypeId', 'startsAt', ...NUMERIC]) {
      const value = incoming.get(key);
      if (value === null || value.length === 0) continue;
      raw[key] = NUMERIC.has(key) ? Number(value) : value;
    }
    const parsed = VenueSearchQuerySchema.safeParse(raw);
    if (!parsed.success) {
      return errorResponse(
        new ApiError(400, {
          code: 'validation_failed',
          message: 'That venue search could not be read.',
          fieldErrors: [],
        }),
      );
    }

    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed.data)) {
      if (value !== undefined && typeof value !== 'object') params.set(key, String(value));
    }
    const page = VenuePageSchema.parse(
      await apiFetch<unknown>({
        path: `/businesses/venues?${params.toString()}`,
        forward: forwardedFrom(request),
      }),
    );
    return NextResponse.json(page, { headers: { 'Cache-Control': 'no-store' } });
  });
}
