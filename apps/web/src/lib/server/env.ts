import 'server-only';

/**
 * The environment, parsed once against `webEnvSchema` from `@jeiger/config`.
 *
 * CLAUDE.md's rule is "runtime values only via `ConfigService`" on the API
 * side; the web half of that is this module — nothing else in `apps/web` reads
 * `process.env` for a server value, so there is one place where a missing
 * variable is discovered and one shape the rest of the app sees.
 *
 * ## `import 'server-only'` is the actual boundary
 *
 * A Client Component that imports this file fails the **build**, not a review.
 * That is the mechanism this app relies on instead of `experimental.taint`,
 * which would switch the App Router to React's experimental channel (its own
 * docs say it is "not recommended for production") and lose against CLAUDE.md's
 * latest-stable rule. Confirmed with the user; PRD §12. `lib/server/taint.ts`
 * holds the calls for when that changes.
 *
 * ## Why it is lazy
 *
 * `next build` evaluates modules at build time, when `CSRF_SECRET` and
 * `API_INTERNAL_URL` are deliberately absent — the Dockerfile passes only
 * `NEXT_PUBLIC_*` as build args, because a build arg lands in the image
 * history. Parsing at import time would fail the build for a value that is
 * supplied at *run* time. So the parse happens on first read and is memoised.
 */

import { consumerEnvSchema, webEnvSchema, type WebEnv } from '@jeiger/config/env.schema';

let parsed: WebEnv | undefined;

/**
 * The validated server environment.
 *
 * @throws if a required variable is missing or malformed — at the first request
 * that needs it, with the field names zod reports. A pod that cannot read its
 * own configuration should fail visibly rather than serve a broken page.
 */
export function serverEnv(): WebEnv {
  if (parsed !== undefined) return parsed;

  const result = webEnvSchema.safeParse(process.env);
  if (!result.success) {
    const fields = result.error.issues
      .map((issue) => issue.path.join('.'))
      .filter((name, index, all) => all.indexOf(name) === index)
      .join(', ');
    // The names, never the values: this message reaches a log.
    throw new Error(`apps/web is misconfigured; check these environment variables: ${fields}`);
  }

  parsed = result.data;
  return parsed;
}

/** True in `next dev`. The one thing several modules branch on. */
export function isDev(): boolean {
  return process.env.NODE_ENV === 'development';
}

/**
 * The public values, as a plain object safe to hand to a Client Component.
 *
 * Reading them through here rather than through `process.env.NEXT_PUBLIC_*` at
 * a dozen call sites means the set that crosses the boundary is enumerable —
 * which is what `test/bundle/client-env.test.ts` asserts against the built
 * chunks.
 */
export function publicEnv(): {
  readonly apiUrl: string;
  readonly siteUrl: string;
  readonly cdnUrl: string;
  readonly colyseusUrl: string;
  readonly captchaProvider: string;
  readonly captchaSiteKey: string | undefined;
} {
  return {
    apiUrl: process.env['NEXT_PUBLIC_API_URL'] ?? '',
    siteUrl: process.env['NEXT_PUBLIC_SITE_URL'] ?? '',
    cdnUrl: process.env['NEXT_PUBLIC_CDN_URL'] ?? '',
    colyseusUrl: process.env['NEXT_PUBLIC_COLYSEUS_URL'] ?? '',
    captchaProvider: process.env['NEXT_PUBLIC_CAPTCHA_PROVIDER'] ?? 'none',
    captchaSiteKey: process.env['NEXT_PUBLIC_CAPTCHA_SITE_KEY'],
  };
}

/** `API_INTERNAL_URL` with the version prefix the API mounts everything under. */
export function apiBaseUrl(): string {
  return `${serverEnv().API_INTERNAL_URL.replace(/\/+$/u, '')}/api/v1`;
}

/**
 * The key `POST /api/revalidate` verifies the CMS push with (P90b · ADR-116 §4),
 * or `undefined` when it is unset **or too short to be the HMAC key it claims
 * to be** — both mean "refuse every push", never "accept unsigned ones".
 *
 * Read through `consumerEnvSchema`'s own field rather than `serverEnv()`,
 * which parses the shared `webEnvSchema` and so never sees a consumer-only
 * key (the `.well-known` routes read theirs the same way).
 */
export function cmsRevalidateSecret(): string | undefined {
  const secret = consumerEnvSchema.shape.CMS_REVALIDATE_SECRET.safeParse(
    process.env['CMS_REVALIDATE_SECRET'] || undefined,
  );
  return secret.success ? secret.data : undefined;
}

/**
 * The business dashboard's origin (TASK-252 · q1480), with no trailing slash,
 * or `undefined` when unset or not a URL — `/for-business` then leaves out its
 * two dashboard links rather than linking somewhere wrong. Read through
 * `consumerEnvSchema`'s own field, like `cmsRevalidateSecret`.
 */
export function businessSiteUrl(): string | undefined {
  const value = consumerEnvSchema.shape.BUSINESS_SITE_URL.safeParse(
    process.env['BUSINESS_SITE_URL'] || undefined,
  );
  return value.success && value.data !== undefined ? value.data.replace(/\/+$/u, '') : undefined;
}

/**
 * Stripe Elements' publishable key for the gift checkout (P76), or `undefined`
 * on a deployment without one — the checkout then says it cannot take
 * payments. Public by definition; `consumerEnvSchema` catalogues it.
 */
export function stripePublishableKey(): string | undefined {
  const value = process.env['NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY']?.trim() ?? '';
  return value.length > 0 ? value : undefined;
}
