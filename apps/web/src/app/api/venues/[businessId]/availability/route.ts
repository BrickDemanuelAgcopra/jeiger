/**
 * `GET /api/venues/:businessId/availability` — the Game form's availability
 * calendar (TASK-281, `EVT-25`), relayed to
 * `GET /businesses/:businessId/venue-availability`.
 *
 * Public on the API and read-only here (`unguarded`): no token is needed and
 * none is sent. The query is re-parsed with the contracts schema rather than
 * forwarded blind, and the answer parsed before it is handed on; a 404 (the
 * flag off, the type not offered) is passed through so the form keeps its
 * plain date and time boxes.
 */

import { NextResponse } from 'next/server';
import {
  IdSchema,
  VenueCalendarAvailabilityQuerySchema,
  VenueCalendarAvailabilitySchema,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { errorResponse, forwardedFrom, unguarded } from '@/lib/server/bff';

const KEYS = ['venueTypeId', 'venueTypeKey', 'from', 'days', 'durationMin', 'units', 'partySize'];

export async function GET(
  request: Request,
  context: { params: Promise<{ businessId: string }> },
): Promise<NextResponse> {
  return unguarded(async () => {
    const { businessId } = await context.params;
    const incoming = new URL(request.url).searchParams;
    const raw: Record<string, string> = {};
    for (const key of KEYS) {
      const value = incoming.get(key);
      if (value !== null && value.length > 0) raw[key] = value;
    }
    const parsed = VenueCalendarAvailabilityQuerySchema.safeParse(raw);
    if (!IdSchema.safeParse(businessId).success || !parsed.success) {
      return errorResponse(
        new ApiError(400, {
          code: 'validation_failed',
          message: 'That availability request could not be read.',
          fieldErrors: [],
        }),
      );
    }
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(parsed.data)) {
      if (value !== undefined) params.set(key, String(value));
    }
    const calendar = VenueCalendarAvailabilitySchema.parse(
      await apiFetch<unknown>({
        path: `/businesses/${businessId}/venue-availability?${params.toString()}`,
        forward: forwardedFrom(request),
      }),
    );
    return NextResponse.json(calendar, { headers: { 'Cache-Control': 'no-store' } });
  });
}
