'use client';

/**
 * The browser's entitlement client (`PLAN-2`, PDD §6).
 *
 * ## It is the same SDK the server uses
 *
 * `createEntitlementClient` from `@jeiger/contracts` is transport-free by
 * design — it takes the `fetch` the caller already has. `lib/server/can.ts`
 * binds it to the internal API URL and a bearer token; this binds it to
 * `/api/v1`, the BFF route that attaches the token server-side. Same batching,
 * same coalescing, same 30-second memo, same `gateOutcome` split, same
 * resolver behind it. A client gate and the `@Requires()` guard on the mutation
 * therefore cannot disagree — which is the property PDD §6 asks for.
 *
 * ## One client per provider, not per component
 *
 * The SDK coalesces keys asked for in the same tick into a single request.
 * That only works if every component shares one instance, which is what the
 * context is for: a page with twenty gated controls makes one round trip rather
 * than twenty on first paint.
 *
 * `useState` with an initialiser rather than `useMemo`: a memo may be discarded
 * and recomputed, and a discarded client takes its in-flight batch with it.
 */

/*
 * **First, and the order matters.** ES modules evaluate in import order, so
 * this has to precede `@jeiger/contracts` — that module *constructs* its
 * schemas at evaluation time, and zod's JIT arms itself on first use. Placed
 * after, the config runs too late and the browser still reports a
 * `script-src blocked eval`. See `lib/zod-config.ts`.
 */
import { ZOD_JIT_DISABLED } from '@/lib/zod-config';

import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { createEntitlementClient, type EntitlementClient } from '@jeiger/contracts';

/** The BFF prefix. `${baseUrl}/me/can` is what the SDK builds. */
const BFF_BASE_URL = '/api/v1';

/** Referenced so the side-effect import above cannot be tree-shaken away. */
const JITLESS = ZOD_JIT_DISABLED;

interface CanContextValue {
  readonly client: EntitlementClient;
  /** Drop the memo — called after a purchase or a plan change. */
  readonly invalidate: () => void;
}

const CanContext = createContext<CanContextValue | undefined>(undefined);

/**
 * `businessId`: the business a dashboard subtree acts on (ADR-176). The
 * listing layout nests a second provider with it, keyed by the id, so every
 * gate under `/b/:businessId` gets the route's answer and the memo is never
 * shared between two businesses. `groupId` and `networkId` do the same under
 * `/g/:groupId` and `/n/:networkId` (ADR-177). Pass at most one.
 */
export function CanProvider({
  children,
  businessId,
  groupId,
  networkId,
}: {
  readonly children: ReactNode;
  readonly businessId?: string;
  readonly groupId?: string;
  readonly networkId?: string;
}): React.JSX.Element {
  // `JITLESS` is read here for the same reason it exists: to pin the import.
  void JITLESS;

  const [client] = useState<EntitlementClient>(() =>
    createEntitlementClient({
      baseUrl: BFF_BASE_URL,
      ...(businessId === undefined ? {} : { businessId }),
      ...(groupId === undefined ? {} : { groupId }),
      ...(networkId === undefined ? {} : { networkId }),
      /*
       * An adapter rather than `fetch` itself: `EntitlementFetch` is declared
       * structurally with `signal: unknown` so `@jeiger/contracts` stays
       * buildable under a DOM-free `lib` (which is what `apps/api` compiles
       * with), and that makes it wider than the real `fetch` where TypeScript
       * checks contravariantly.
       */
      fetch: (url, init) =>
        globalThis.fetch(url, {
          ...(init?.method === undefined ? {} : { method: init.method }),
          ...(init?.headers === undefined ? {} : { headers: init.headers }),
          ...(init?.signal instanceof AbortSignal ? { signal: init.signal } : {}),
          // The session cookie is `HttpOnly` and same-origin; this is what
          // attaches it. No `Authorization` header is set here and none can be
          // — the browser cannot read the token.
          credentials: 'same-origin',
        }),
    }),
  );

  const invalidate = useCallback(() => {
    client.invalidate();
  }, [client]);

  // Memoised: a fresh object every render would re-render every consumer of the
  // context on every parent render, which for a provider wrapping the whole
  // tree is every gated control on the page.
  const value = useMemo(() => ({ client, invalidate }), [client, invalidate]);

  return <CanContext.Provider value={value}>{children}</CanContext.Provider>;
}

/**
 * The client for the surrounding tree.
 *
 * @throws when used outside `CanProvider` — a loud failure at first render
 * rather than every gate silently resolving to "hidden", which would look like
 * a working app that has quietly lost half its buttons.
 */
export function useCanClient(): CanContextValue {
  const value = useContext(CanContext);
  if (value === undefined) {
    throw new Error('useCan must be used inside <CanProvider>.');
  }
  return value;
}
