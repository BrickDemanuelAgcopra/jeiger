import 'server-only';

/**
 * This caller's resolved flags — `GET /flags/evaluate` with the session and the
 * edge headers (P72).
 *
 * `cached.ts`'s `publicFlag` is the anonymous answer, cached across requests,
 * and is right for the signed-out home feed. It is wrong for a control a
 * signed-in person sees: a flag enabled for a country resolves off for a caller
 * whose country the request does not carry, and a `beta` flag resolves off for
 * anybody anonymous. So a per-person surface (the chat composer's extras) asks
 * here, once per request (`cache`), and never in a `"use cache"` scope, which
 * cannot read the session.
 *
 * Booleans only, as the endpoint promises; every failure resolves off.
 */

import { cache } from 'react';
import type { FlagKey } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { forwardedFromHeaders } from '@/lib/server/bff';
import { accessToken } from '@/lib/server/session';

const myFlags = cache(async (): Promise<Readonly<Record<string, boolean>>> => {
  try {
    const response = await apiFetch<{ flags: Record<string, boolean> }>({
      path: '/flags/evaluate?platform=web',
      accessToken: await accessToken(),
      forward: await forwardedFromHeaders(),
    });
    return response.flags;
  } catch {
    return {};
  }
});

/** Several of this caller's flags at once; an unknown or unreachable one is `false`. */
export async function myFlagsOf<K extends FlagKey>(
  keys: readonly K[],
): Promise<Record<K, boolean>> {
  const flags = await myFlags();
  return Object.fromEntries(keys.map((key) => [key, flags[key] === true])) as Record<K, boolean>;
}
