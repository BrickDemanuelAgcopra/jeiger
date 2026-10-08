/**
 * `can()` on the phone — PDD §6 step 0 for a screen.
 *
 * PRD §5.3: *"Clients ask `can(user, "event.create.date")`, never
 * `if (plan === "premium")`."* CLAUDE.md says the same as an absolute
 * prohibition: no plan or region conditionals in client code.
 *
 * **No policy lives here.** `createEntitlementClient` in `@jeiger/contracts` is
 * the SDK, deliberately transport-free, and the resolver behind `GET /me/can`
 * is the same one `@Requires()` runs on the server — so a screen cannot draw a
 * button the mutation behind it will refuse.
 *
 * ## One client for the app, not one per request
 *
 * `apps/web` builds a fresh client per render and says why: a server handles
 * many users, and a shared memo would answer one person's entitlements for
 * another. A phone is the opposite — there is exactly one viewer — so a single
 * long-lived client is correct, and its 30-second memo is what keeps twenty
 * gated controls on one screen to one round trip.
 *
 * It **must** be dropped on sign-out, and {@link resetEntitlements} is that.
 * Skipping it would be the same cache bug the web app avoids, arrived at from
 * the other direction: the previous account's answers served to the next one.
 */

import {
  createEntitlementClient,
  gateOutcome,
  type Decision,
  type EntitlementClient,
  type FeatureKey,
  type GateOutcome,
} from '@jeiger/contracts';

import { storefrontHeaders } from './api/http';
import { apiBaseUrl } from './env';
import { accessToken } from './session/session-store';

let client: EntitlementClient | undefined;

function entitlements(): EntitlementClient {
  client ??= createEntitlementClient({
    baseUrl: apiBaseUrl(),
    /*
     * An adapter rather than `globalThis.fetch` itself, for the reason
     * `apps/web`'s client gives: `EntitlementFetch` types `signal` as
     * `unknown` so the contracts package stays buildable under a `lib` with no
     * DOM types, which makes it wider than the real `fetch` in the one place
     * TypeScript checks contravariantly.
     */
    fetch: (url, init) =>
      globalThis.fetch(url, {
        ...(init?.method === undefined ? {} : { method: init.method }),
        ...(init?.headers === undefined ? {} : { headers: init.headers }),
        ...(init?.signal instanceof AbortSignal ? { signal: init.signal } : {}),
      }),
    headers: async (): Promise<Record<string, string>> => {
      const token = await accessToken();
      // No token is not an error: `/me/can` is authenticated, so an anonymous
      // caller gets a 401 and the SDK resolves every key to its documented
      // `UNREACHABLE` — denied, control hidden. Correct for a signed-out
      // visitor browsing the public feed.
      // TASK-107h: the build's brand too — `/me/can` answers for a storefront
      // (its feature set is step 1), and a brand account's token is refused
      // on the core.
      return {
        ...storefrontHeaders(),
        ...(token === null ? {} : { Authorization: `Bearer ${token}` }),
      };
    },
  });

  return client;
}

/** One capability, for the signed-in viewer. */
export async function can(key: FeatureKey): Promise<Decision> {
  return entitlements().can(key);
}

/** Several at once — one round trip. */
export async function canAll(
  keys: readonly FeatureKey[],
): Promise<Partial<Record<FeatureKey, Decision>>> {
  return entitlements().canAll(keys);
}

/**
 * What a screen should do: render it, render it behind an upgrade prompt, or
 * render nothing.
 *
 * The three-way split is the SDK's: `plan` and `quota` are things the viewer
 * can act on, so they get a prompt; `flag`, `geo`, `mode` and `role` are not,
 * so the control disappears. A disabled button with no explanation advertises
 * an unreleased feature, or names a country restriction.
 */
export async function gate(key: FeatureKey): Promise<GateOutcome> {
  return entitlements().gate(key);
}

/** Several keys as outcomes — the shape a screen actually wants. */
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

/**
 * Drop the memo. Called on sign-in and sign-out.
 *
 * Both, not just sign-out: signing in *as somebody else* on the same device
 * would otherwise inherit the previous account's cached decisions for thirty
 * seconds, which is long enough to render a screen.
 */
export function resetEntitlements(): void {
  client = undefined;
}
