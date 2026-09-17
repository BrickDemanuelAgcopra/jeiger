/**
 * `POST /api/games/:gameId/commit` — seal a pick (`RPS-6`; P62 · TASK-062).
 *
 * The move goes to the API on the player's own session, never through the
 * room (ADR-067 §1): a compromised game server cannot pick for anybody. This
 * handler is that session's proxy for one body shape — the hash, checked
 * against the contracts' `RpsCommitHashSchema` before the API sees it — and
 * mirrors the API's answer with its status intact: a 409 `already_committed`
 * or `window_closed` stays a 409 the arena can name.
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';
import { RpsCommitHashSchema } from '@jeiger/contracts';

import { rawApiFetch } from '@/lib/server/api-client';
import { envelopeResponse, forwardedFrom, guarded, readJsonBody } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const BodySchema = z.object({ commit: RpsCommitHashSchema }).strict();

export async function POST(
  request: Request,
  context: { readonly params: Promise<{ gameId: string }> },
): Promise<NextResponse> {
  return guarded(request, async () => {
    const body = BodySchema.safeParse(await readJsonBody(request));
    if (!body.success) {
      return envelopeResponse(400, {
        code: 'validation_failed',
        message: 'A commit is a lower-case hex sha256 digest.',
        fieldErrors: [],
      });
    }
    const { gameId } = await context.params;
    const response = await rawApiFetch({
      method: 'POST',
      path: `/games/${encodeURIComponent(gameId)}/commit`,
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
