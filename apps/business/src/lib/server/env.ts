import 'server-only';

/**
 * The environment, parsed once against `businessEnvSchema` from
 * `@jeiger/config`.
 *
 * CLAUDE.md's rule is "runtime values only via `ConfigService`" on the API
 * side; the web half of that is this module — nothing else in `apps/business`
 * reads `process.env` for a server value, so there is one place where a missing
 * variable is discovered and one shape the rest of the app sees.
 *
 * The one deliberate exception is `src/proxy.ts`, which reads `CSRF_SECRET`,
 * `NEXT_PUBLIC_SITE_URL` and the two origins directly: it runs before and
 * outside a request scope, on every request, and importing a `server-only`
 * module into it would be both unnecessary and a parse of the whole environment
 * on the app's hottest path.
 *
 * ## `import 'server-only'` is the actual boundary
 *
 * A Client Component that imports this file fails the **build**, not a review.
 * `test/unit/server-boundary.test.ts` walks the import graph from every
 * `'use client'` module and names the path when one reaches here, because the
 * failure Next reports points at the last file in the chain rather than the
 * first.
 *
 * ## Why it is lazy
 *
 * `next build` evaluates modules at build time, when `CSRF_SECRET` and
 * `API_INTERNAL_URL` are deliberately absent — `infra/docker/web.Dockerfile`
 * passes only `NEXT_PUBLIC_*` as build args, because a build arg lands in the
 * image history. Parsing at import time would fail the build for a value that
 * is supplied at *run* time. So the parse happens on first read and is
 * memoised.
 */

import { businessEnvSchema, type BusinessEnv } from '@jeiger/config/env.schema';

let parsed: BusinessEnv | undefined;

/**
 * The validated server environment.
 *
 * @throws if a required variable is missing or malformed — at the first request
 * that needs it, with the field names zod reports.
 */
export function serverEnv(): BusinessEnv {
  parsed ??= businessEnvSchema.parse(process.env);
  return parsed;
}

/** Where server-side calls reach the API. Never the public ingress. */
export function apiBaseUrl(): string {
  return `${serverEnv().API_INTERNAL_URL.replace(/\/+$/u, '')}/api/v1`;
}

/**
 * The Stripe publishable key, or `undefined` when this deployment has none.
 *
 * Read through here rather than off `process.env` at a component, so the
 * billing screen's "the card form is not configured" state is decided in one
 * place. `NEXT_PUBLIC_*` so it also reaches the browser bundle — which is
 * correct for a publishable key and is asserted by
 * `packages/config`'s own schema test, not assumed here.
 */
export function stripePublishableKey(): string | undefined {
  return serverEnv().NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
}

/** The CDN origin, for `next/image` and the CSP. */
export function cdnUrl(): string {
  return serverEnv().NEXT_PUBLIC_CDN_URL;
}

/** This app's own origin, as the browser will send it in `Origin`. */
export function siteUrl(): string {
  return serverEnv().NEXT_PUBLIC_SITE_URL;
}

/**
 * The consumer site's origin (TASK-336), with no trailing slash, or
 * `undefined` when unset or not a URL: the organization console then leaves
 * out its link to the public brand page rather than pointing at a guessed
 * host. Read through `businessEnvSchema`'s own field and not `serverEnv()`, so
 * a bad value costs one link and never the page.
 */
export function consumerSiteUrl(): string | undefined {
  const value = businessEnvSchema.shape.CONSUMER_SITE_URL.safeParse(
    process.env['CONSUMER_SITE_URL'] || undefined,
  );
  return value.success && value.data !== undefined ? value.data.replace(/\/+$/u, '') : undefined;
}
