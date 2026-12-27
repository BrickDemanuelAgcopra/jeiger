import 'server-only';

/**
 * The `"use cache"` reads (CLAUDE.md, Frontend: "Cache with `\"use cache\"`,
 * `cacheTag`/`cacheLife`; revalidate with `revalidateTag`/`updateTag`").
 *
 * ## Data, not page shells — and that is forced, not chosen
 *
 * A nonce-based CSP and a prerendered static shell are mutually exclusive: the
 * shell is built with no request, so its inline bootstrap script carries no
 * nonce and every view reports a violation. Next's own CSP guide says so. This
 * app mints a nonce per request, so every route is dynamically rendered — and
 * what `"use cache"` buys here is that the *public, identical-for-everyone*
 * reads inside those renders happen once rather than per request.
 *
 * That is still worth having. Without it, every signed-out visitor to the home
 * feed costs a round trip to `/auth/oauth/providers` and one to
 * `/flags/evaluate`, on the first paint, before anything is drawn.
 *
 * ## The rule this file exists to obey
 *
 * **A `"use cache"` scope cannot read `cookies()` or `headers()`** — Next
 * raises `next-request-in-use-cache`, and on a dynamically rendered route that
 * happens at *runtime*, so it passes `next build` and fails under
 * `next start`. Everything cached here is therefore anonymous by construction:
 * no function below takes a token, and none of them calls `apiFetch` with one.
 * If a later prompt needs a per-account cached read, the value it keys on has
 * to be passed in as an argument.
 *
 * ## Every scope names its own lifetime
 *
 * `cacheLife` is called explicitly in each one rather than inheriting the
 * `default` profile, so the cost of a stale answer is stated where somebody
 * reading the function can see it.
 */

import { cacheLife, cacheTag } from 'next/cache';
import { MasonryPageSchema, type FlagKey } from '@jeiger/contracts';

import { apiFetch } from '@/lib/server/api-client';
import { hostForward, requestBrandHost } from '@/lib/server/bff';
import { showcaseOf, type ShowcasePicture } from '@/lib/showcase';

/**
 * Cache tags, so a Server Action can invalidate precisely.
 *
 * Named constants rather than string literals at the call sites: a typo in a
 * tag is an invalidation that silently never happens, which is indistinguishable
 * from a cache that is working.
 */
export const CACHE_TAGS = {
  /** Which social buttons the sign-in page draws. */
  oauthProviders: 'oauth-providers',
  /** Public flag evaluation for the signed-out shell. */
  publicFlags: 'public-flags',
  /**
   * The viewer's Date Mode state.
   *
   * Here rather than in `actions/mode.actions.ts` because that file carries
   * `'use server'`, and a `'use server'` module may export **only async
   * functions** — a exported const makes Turbopack report the module as having
   * no exports at all, which surfaces as a mystifying import error three files
   * away. Every cache tag therefore lives in this one non-action module.
   */
  datingMode: 'me-dating-mode',
  /** The storefront's name, logo, favicon and colours (`GET /brand`, TASK-107g). */
  storefront: 'brand-storefront',
  /** The product pictures around the sign-up form (TASK-306). */
  showcase: 'product-showcase',
} as const;

/**
 * The social providers this deployment can actually complete a sign-in with.
 *
 * Anonymous, identical for every visitor, and changed only by an administrator
 * editing `oauth.providers` — so `hours` rather than `minutes`. A provider
 * turned off stays on the sign-in page for up to an hour; the button then fails
 * with the API's own "that sign-in method is not available", which is a worse
 * message than not drawing it but is not a security boundary. An administrator
 * who needs it gone immediately has `updateTag`.
 */
export async function cachedOauthProviders(): Promise<readonly string[]> {
  return oauthProvidersOn(await requestBrandHost());
}

/**
 * Keyed on the storefront (TASK-107g): `oauth.providers` is brand-scoped, so a
 * brand's sign-in page offers the providers its own row names.
 */
async function oauthProvidersOn(host: string | null): Promise<readonly string[]> {
  'use cache';
  cacheLife('hours');
  cacheTag(CACHE_TAGS.oauthProviders);

  try {
    const response = await apiFetch<{ providers: string[] }>({
      path: '/auth/oauth/providers',
      forward: hostForward(host),
    });
    return response.providers;
  } catch {
    /*
     * An unreachable API means no social buttons rather than a broken page.
     * Email and password sign-in still work, which is the flow that must never
     * depend on a second service being up.
     *
     * The empty list *is* cached, for the `hours` lifetime, which is the one
     * real cost of this choice — recorded in ADR-035.
     */
    return [];
  }
}

/**
 * Public feature flags for the signed-out shell.
 *
 * `/flags/evaluate` is the one `@Public()` flag endpoint and exists precisely
 * because the masonry home feed is the landing page for signed-out visitors. It
 * answers **every** flag as a boolean and takes no key list — the endpoint's own
 * header explains why that is safe: "returns booleans only", never a state, a
 * rollout percentage or a targeting rule.
 *
 * `minutes` rather than `hours`: a flag flip is an operational action and
 * somebody watching a rollout expects it to take effect while they watch.
 *
 * **Anonymous only.** The API resolves `beta` and `rollout` flags to false for a
 * caller with no identity, which is exactly what a `"use cache"` scope can
 * safely hold — there is no token here to key on and none could be read.
 */
export async function cachedPublicFlags(): Promise<Readonly<Record<string, boolean>>> {
  return publicFlagsOn(await requestBrandHost());
}

/**
 * Keyed on the storefront (TASK-107g): a brand's feature set
 * (`brand.disabled_features`) and a flag targeted at brands both answer per
 * brand, so one storefront's flags are never served to another.
 */
async function publicFlagsOn(host: string | null): Promise<Readonly<Record<string, boolean>>> {
  'use cache';
  cacheLife('minutes');
  cacheTag(CACHE_TAGS.publicFlags);

  try {
    const response = await apiFetch<{ flags: Record<string, boolean> }>({
      path: '/flags/evaluate?platform=web',
      forward: hostForward(host),
    });
    return response.flags;
  } catch {
    // Every failure resolves a flag **off** — the rule `modules/flags` states
    // for itself, restated here so the client half cannot disagree with it.
    return {};
  }
}

/**
 * Product pictures for the sign-up page (TASK-306): the first page of the public
 * feed, as anybody signed out sees it, reduced to image addresses. An
 * unreachable feed is an empty list and a plain page.
 */
export async function cachedShowcase(): Promise<readonly ShowcasePicture[]> {
  return showcaseOn(await requestBrandHost());
}

async function showcaseOn(host: string | null): Promise<readonly ShowcasePicture[]> {
  'use cache';
  cacheLife('minutes');
  cacheTag(CACHE_TAGS.showcase);

  try {
    const page = MasonryPageSchema.safeParse(
      await apiFetch<unknown>({ path: '/feed/masonry?limit=40', forward: hostForward(host) }),
    );
    return page.success ? showcaseOf(page.data.items) : [];
  } catch {
    return [];
  }
}

/** One public flag, off when unknown or unreachable. */
export async function publicFlag(key: FlagKey): Promise<boolean> {
  return (await cachedPublicFlags())[key] === true;
}
