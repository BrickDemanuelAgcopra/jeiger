import 'server-only';

/**
 * The signed-in member's resolved feature flags (P93c) — the web app's
 * `myFlagsOf` (P72/P87e), for this console.
 *
 * A capability gated **in the service** (P82b: `outbound_webhooks` gates no
 * feature key, so no route carries `@Requires()` for it) leaves its reads
 * ungated, and a screen that only read them would draw a register form the
 * write refuses with `flag`. So the page asks `GET /flags/evaluate` for itself,
 * with the session **and** the edge headers (a country-targeted flag resolves
 * off for a request from nowhere). The flag decides what to *draw*; the write
 * decides what *happens*, and the two can disagree for the flag cache's
 * lifetime — which is why the refusal is still worded.
 *
 * Every failure is "off", `FlagsService`'s own posture, and `cache()` makes it
 * one round trip per render pass.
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

export async function myFlagsOf<K extends FlagKey>(
  keys: readonly K[],
): Promise<Record<K, boolean>> {
  const flags = await myFlags();
  return Object.fromEntries(keys.map((key) => [key, flags[key] === true])) as Record<K, boolean>;
}
