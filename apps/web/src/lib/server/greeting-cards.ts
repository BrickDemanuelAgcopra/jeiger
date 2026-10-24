/**
 * Greeting cards on the web (TASK-176 · `EVT-17`; PRD §12 q1285): the owner's
 * reads with the session, and the shared card read **anonymously** — no
 * session is sent with a link someone was given, so the API learns nothing
 * about who opened it.
 */

import {
  GreetingCardListSchema,
  GreetingCardPublicSchema,
  GreetingCardSchema,
  IdSchema,
  type GreetingCard,
  type GreetingCardList,
  type GreetingCardPublic,
} from '@jeiger/contracts';

import { ApiError, apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const TOKEN = /^[A-Za-z0-9_-]{43}$/u;

export async function myGreetingCards(): Promise<GreetingCardList | null> {
  const token = await accessToken();
  if (token === undefined) return null;
  const payload = await apiFetch<unknown>({
    path: '/me/greeting-cards',
    accessToken: token,
    forward: await forwardedFromHeaders(),
  });
  const parsed = GreetingCardListSchema.safeParse(payload);
  return parsed.success ? parsed.data : null;
}

export async function greetingCard(id: string): Promise<GreetingCard | null> {
  const token = await accessToken();
  if (token === undefined || !IdSchema.safeParse(id).success) return null;
  try {
    const payload = await apiFetch<unknown>({
      path: `/greeting-cards/${encodeURIComponent(id)}`,
      accessToken: token,
      forward: await forwardedFromHeaders(),
    });
    const parsed = GreetingCardSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}

/** The card a link names, read with no session; `null` for a link that is not (or no longer) one. */
export async function sharedGreetingCard(token: string): Promise<GreetingCardPublic | null> {
  if (!TOKEN.test(token)) return null;
  try {
    const payload = await apiFetch<unknown>({
      path: `/greeting-cards/shared?${new URLSearchParams({ t: token }).toString()}`,
      forward: await forwardedFromHeaders(),
    });
    const parsed = GreetingCardPublicSchema.safeParse(payload);
    return parsed.success ? parsed.data : null;
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) return null;
    throw error;
  }
}
