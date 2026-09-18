/**
 * `GET /api/chat-extras/questions` — the Question Game catalogue (P72 over
 * P71's `GET /chat-extras/questions`). It ships empty; the composer then offers
 * only "ask your own".
 */

import { NextResponse } from 'next/server';
import { z } from 'zod';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFrom, unguarded } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const QuestionListSchema = z
  .object({ items: z.array(z.object({ key: z.string(), text: z.string() }).strict()) })
  .strict();

export async function GET(request: Request): Promise<NextResponse> {
  return unguarded(async () => {
    const result = QuestionListSchema.parse(
      await apiFetch<unknown>({
        path: '/chat-extras/questions',
        accessToken: await accessToken(),
        forward: forwardedFrom(request),
      }),
    );
    return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store, private' } });
  });
}
