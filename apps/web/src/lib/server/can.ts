import 'server-only';

/**
 * `can()` on the server — PDD §6 step 0 for a Server Component.
 *
 * PRD §5.3: "Clients ask `can(user, "event.create.date")`, never
 * `if (plan === "premium")`." CLAUDE.md says the same twice, once as a backend
 * rule and once as "Client gating calls the same `can()` SDK decision (upgrade
 * prompt vs hide)".
 *
 * **This file contains no policy.** `createEntitlementClient` already exists in
 * `@jeiger/contracts` and is deliberately transport-free — it takes the `fetch`
 * the caller already has. All this module does is bind it to the internal API
 * URL and the current request's access token. The resolver behind
 * `GET /me/can` is the same one `@Requires()` runs, so a page cannot render a
 * button the mutation behind it will refuse.
 *
 * ## A fresh client per request, not a module-level singleton
 *
 * The SDK memoises decisions for 30 seconds. A singleton would share that memo
 * across *users* on a server that handles more than one request at a time,
 * which is the worst possible cache bug: one person's entitlements answered for
 * another. `React.cache` scopes the client to a single render pass instead, so
 * twenty gated controls on one page still make one round trip.
 */

import { cache } from 'react';
import {
  createEntitlementClient,
  gateOutcome,
  type Decision,
  type EntitlementClient,
  type FeatureKey,
  type GateOutcome,
} from '@jeiger/contracts';

import { forwardedFromHeaders } from '@/lib/server/bff';
import { apiBaseUrl } from '@/lib/server/env';
import { accessToken } from '@/lib/server/session';

/**
 * The client for this render pass.
 *
 * `cache()` gives one instance per request, which is what makes the SDK's
 * request coalescing work across components that never meet.
 */
const clientForRequest = cache((): EntitlementClient => {
  return createEntitlementClient({
    baseUrl: apiBaseUrl(),
    /*
     * An adapter rather than `globalThis.fetch` itself.
     *
     * `EntitlementFetch` is declared structurally in `@jeiger/contracts` — with
     * `signal: unknown` — so the package stays buildable under a `lib` that has
     * no DOM types, which is what `apps/api` compiles with. That makes it
     * *wider* than the real `fetch` in the one place TypeScript checks
     * contravariantly, so the two are not assignable and a cast would be hiding
     * the mismatch rather than resolving it.
     */
    fetch: (url, init) =>
      globalThis.fetch(url, {
        ...(init?.method === undefined ? {} : { method: init.method }),
        ...(init?.headers === undefined ? {} : { headers: init.headers }),
        ...(init?.signal instanceof AbortSignal ? { signal: init.signal } : {}),
      }),
    headers: async (): Promise<Record<string, string>> => {
      const [token, forward] = await Promise.all([accessToken(), forwardedFromHeaders()]);
      /*
       * P75: the edge's country and city, exactly as every other BFF call
       * forwards them. Without them `/me/can` resolved every key for a caller
       * in no country, so a region- or city-targeted capability — PDD §19's
       * pilots — read "not available" on every page that gates on it, while
       * the API would have allowed the write. Found by the Phase 3 gate's
       * journey, which is the first spec to send the headers at all.
       */
      const geo = forward.geo ?? {};
      // No token is not an error here: `/me/can` is authenticated, so an
      // anonymous caller gets a 401 and the SDK resolves every key to its
      // documented `UNREACHABLE` — denied, and the control hides. That is the
      // correct answer for a signed-out visitor.
      return token === undefined ? { ...geo } : { ...geo, Authorization: `Bearer ${token}` };
    },
  });
});

/** One capability, for this request's viewer. */
export async function can(key: FeatureKey): Promise<Decision> {
  return clientForRequest().can(key);
}

/** Several at once — one round trip, whatever the component tree looks like. */
export async function canAll(
  keys: readonly FeatureKey[],
): Promise<Partial<Record<FeatureKey, Decision>>> {
  return clientForRequest().canAll(keys);
}

/**
 * What a screen should do: render it, render it with an upgrade prompt, or
 * render nothing.
 *
 * The three-way split is the SDK's (`gateOutcome`): `plan` and `quota` are
 * things the user can act on, so they get a prompt; `flag`, `geo`, `mode` and
 * `role` are not, so the control disappears. A disabled button with no
 * explanation advertises an unreleased feature or names a country restriction.
 */
export async function gate(key: FeatureKey): Promise<GateOutcome> {
  return clientForRequest().gate(key);
}

/**
 * Resolve several keys into their outcomes in one call.
 *
 * The shape a page actually wants — it is asking "which of these controls do I
 * draw", not "what is the reason for each".
 */
export async function gateAll(
  keys: readonly FeatureKey[],
): Promise<Partial<Record<FeatureKey, GateOutcome>>> {
  const decisions = await canAll(keys);
  const outcomes: Partial<Record<FeatureKey, GateOutcome>> = {};

  for (const key of keys) {
    const decision = decisions[key];
    if (decision !== undefined) outcomes[key] = gateOutcome(decision);
  }

  return outcomes;
}
