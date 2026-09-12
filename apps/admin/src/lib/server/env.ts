import 'server-only';

/**
 * The environment, parsed once against `adminEnvSchema` from `@jeiger/config`.
 *
 * CLAUDE.md's rule is "runtime values only via `ConfigService`" on the API
 * side; the web half of that is this module — nothing else in `apps/admin`
 * reads `process.env` for a server value, so there is one place where a missing
 * variable is discovered and one shape the rest of the app sees.
 *
 * The one deliberate exception is `src/proxy.ts`, which reads
 * `ADMIN_IP_ALLOWLIST` and `CSRF_SECRET` directly: it runs before and outside a
 * request scope, on every request, and importing a `server-only` module into it
 * would be both unnecessary and a parse of the whole environment on the app's
 * hottest path.
 *
 * ## `import 'server-only'` is the actual boundary
 *
 * A Client Component that imports this file fails the **build**, not a review.
 * That matters more here than in the consumer app: `ADMIN_IP_ALLOWLIST` is the
 * operator's office ranges, and a `NEXT_PUBLIC_` version of it would publish
 * them to every visitor. `test/unit/env.test.ts` asserts the directive is
 * present, so removing it fails a test rather than shipping quietly.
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

import { adminEnvSchema, type AdminEnv } from '@jeiger/config/env.schema';

let parsed: AdminEnv | undefined;

/**
 * The validated server environment.
 *
 * @throws if a required variable is missing or malformed — at the first request
 * that needs it, with the field names zod reports. A pod that cannot read its
 * own configuration should fail visibly rather than serve a broken page.
 */
export function serverEnv(): AdminEnv {
  if (parsed !== undefined) return parsed;

  const result = adminEnvSchema.safeParse(process.env);
  if (!result.success) {
    const fields = result.error.issues
      .map((issue) => issue.path.join('.'))
      .filter((name, index, all) => all.indexOf(name) === index)
      .join(', ');
    // The names, never the values: this message reaches a log.
    throw new Error(`apps/admin is misconfigured; check these environment variables: ${fields}`);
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
 * and short, because this console's browser code talks only to this origin.
 * `ADMIN_IP_ALLOWLIST` is conspicuously not here and must never be.
 */
export function publicEnv(): {
  readonly siteUrl: string;
  readonly captchaProvider: string;
  readonly captchaSiteKey: string | undefined;
} {
  return {
    siteUrl: process.env['NEXT_PUBLIC_SITE_URL'] ?? '',
    captchaProvider: process.env['NEXT_PUBLIC_CAPTCHA_PROVIDER'] ?? 'none',
    captchaSiteKey: process.env['NEXT_PUBLIC_CAPTCHA_SITE_KEY'],
  };
}

/** `API_INTERNAL_URL` with the version prefix the API mounts everything under. */
export function apiBaseUrl(): string {
  return `${serverEnv().API_INTERNAL_URL.replace(/\/+$/u, '')}/api/v1`;
}
