/**
 * `POST /api/games/:gameId/reveal` — prove the pick that was sealed (`RPS-6`;
 * P62 · TASK-062).
 *
 * The same shape as `commit/route.ts`: one body the contracts validate (a
 * hand and a hex nonce), the player's own session, the API's answer mirrored.
 * A reveal the API refuses as forged is a 409 `forged_reveal` here too — and
 * the API has already logged it (ADR-066), which is the point.
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { RpsHandSchema, RpsNonceSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { envelopeResponse, forwardedFrom, guarded, readJsonBody } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const BodySchema = z.object({ pick: RpsHandSchema, nonce: RpsNonceSchema }).strict();

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ gameId: string }> },
): Promise<NextResponse> {
  return guarded(request, async () => {
    const body = BodySchema.safeParse(await readJsonBody(request));
    if (!body.success) {
      return envelopeResponse(400, {
        code: 'validation_failed',
        message: 'A reveal is a hand and the nonce it was sealed with.',
        fieldErrors: [],
      });
    }
    const { gameId } = await context.params;
    const response = await rawApiFetch({
      method: 'POST',
      path: `/games/${encodeURIComponent(gameId)}/reveal`,
      body: body.data,
      accessToken: await accessToken(),
      forward: forwardedFrom(request),
    });
    // Mirrored with its status intact, as `/api/v1/me/can` does.
    return new NextResponse(await response.text(), {
      status: response.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store, private' },
    });
  });
}
