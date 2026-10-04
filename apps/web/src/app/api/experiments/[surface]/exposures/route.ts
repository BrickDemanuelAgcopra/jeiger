/**
 * `POST /api/experiments/:surface/exposures` — "this person was just shown
 * their arm here" (TASK-105c · `FLAG-1`; ADR-160 §3).
 *
 * ## Why from the browser, through the BFF
 *
 * An exposure counts a person into an arm's results, so it is posted when the
 * arm is **on screen** — by `ExposureBeacon`, after the page painted — never
 * while a Server Component renders, which also happens for a prefetch nobody
 * looked at. It comes here rather than to the API origin so the session's
 * token and the edge headers (the country the flag's targeting is asked of)
 * travel with it.
 *
 * ## The body carries no arm
 *
 * Only the surface (in the path, checked against the catalogue) and the
 * platform hint go to the API; the API recomputes the arm and records that
 * (ADR-160 §3). The answer is mirrored: the arm recorded, or `null`.
 *
 * ## Guarded like any other cookie-authenticated mutation
 *
 * Same origin and the CSRF header (`guarded`): it writes a row about the
 * signed-in person, so another site must not be able to make it.
 */

import { NextResponse } from 'next/server';
import { ExperimentExposureSchema, ExperimentSurfaceSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { envelopeResponse, forwardedFrom, guarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ surface: string }> },
): Promise<NextResponse> {
  return guarded(request, async () => {
    const surface = ExperimentSurfaceSchema.safeParse((await context.params).surface);
    if (!surface.success) {
      return envelopeResponse(400, {
        code: 'validation_failed',
        message: 'There is no such experiment surface.',
        fieldErrors: [],
      });
    }

    const token = await accessToken();
    if (token === undefined) {
      return envelopeResponse(401, {
        code: 'unauthenticated',
        message: 'Please sign in again.',
        fieldErrors: [],
      });
    }

    const response = await rawApiFetch({
      method: 'POST',
      path: `/experiments/${surface.data}/exposures`,
      body: { platform: 'web' },
      accessToken: token,
      forward: forwardedFrom(request),
    });
    if (!response.ok) {
      return new NextResponse(await response.text(), {
        status: response.status,
        headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private' },
      });
    }

    const parsed = ExperimentExposureSchema.safeParse(await response.json());
    if (!parsed.success) {
      return envelopeResponse(502, {
        code: 'service_unavailable',
        message: 'The API answered an exposure with a shape this app does not recognise.',
        fieldErrors: [],
      });
    }
    return NextResponse.json(parsed.data, { headers: { 'Cache-Control': 'no-store, private' } });
  });
}
