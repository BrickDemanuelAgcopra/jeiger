/**
 * What a composer offers before a message is sent (P71 · `SOC-2`; P73 on the phone).
 *
 * `GET /chat-extras/gifs?q=` is the provider's search proxied through the API,
 * so the provider key stays server-side and the provider never sees the
 * person; a GIF is sent by **id** (`extra: { type: 'gif', gifId }`) and the
 * server re-resolves it at the configured rating. `GET /chat-extras/questions`
 * is the Question Game catalogue in the caller's language.
 */

import { GifSearchResultSchema, type Gif } from '@jeiger/contracts';
import { z } from 'zod';

import { api, query } from './client';

export async function searchGifs(q: string): Promise<readonly Gif[]> {
  const result = await api({ path: `/chat-extras/gifs${query({ q })}` }, GifSearchResultSchema);
  return result.items;
}

/** The web BFF's schema for this route, restated: contracts declare none for it. */
const QuestionListSchema = z
  .object({ items: z.array(z.object({ key: z.string(), text: z.string() }).strict()) })
  .strict();

export async function questions(): Promise<readonly { key: string; text: string }[]> {
  const result = await api({ path: '/chat-extras/questions' }, QuestionListSchema);
  return result.items;
}
