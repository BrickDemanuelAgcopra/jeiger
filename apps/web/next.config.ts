/**
 * `web-consumer` (PDD §16) — the consumer app's build configuration.
 *
 * Every option here is either required by something that already exists in this
 * repository or named by CLAUDE.md (Frontend). Nothing is on by default and
 * nothing is on speculatively.
 *
 * ## `output: 'standalone'` is not optional
 *
 * `infra/docker/web.Dockerfile` was written in P06 against an app that did not
 * exist yet, and it copies `.next/standalone`. Without this the `COPY` fails —
 * loudly, which is the right outcome — and the image cannot be produced. The
 * same file also requires a `build` script, a `public/` directory and an
 * `/api/health` route, all of which P28 supplies.
 *
 * ## What is deliberately *not* here
 *
 * **`experimental.taint`.** CLAUDE.md names `taint` for server-only data, but
 * the flag "also enables the React `experimental` channel for the `app`
 * directory" and its own documentation says it is "not recommended for
 * production" — which loses against CLAUDE.md's "install anything but the
 * latest stable" prohibition. The boundary is enforced by `server-only`
 * imports in `src/lib/server/*` and by BFF return types that cannot carry a
 * token; `src/lib/server/taint.ts` holds the calls behind one boolean so
 * turning this on later is a one-line change. Confirmed with the user; PRD §12.
 *
 * **`images.domains`.** Deprecated in Next 16 in favour of `remotePatterns`,
 * which is what CLAUDE.md asks for anyway ("`next/image` with explicit
 * `remotePatterns`").
 *
 * **A `headers()` block.** Security headers are set in `src/proxy.ts` instead,
 * because the CSP carries a per-request nonce and a static header table cannot.
 * Putting half the headers here and half there would be two places to audit.
 */

import { availableParallelism } from 'node:os';

import type { NextConfig } from 'next';
import createNextIntlPlugin from 'next-intl/plugin';

const withNextIntl = createNextIntlPlugin('./src/i18n/request.ts');

/**
 * Where `next/image` may fetch from.
 *
 * The CDN origin is an environment value because it differs per deployment
 * (MinIO locally, a CDN in production), and it is `NEXT_PUBLIC_*` because the
 * browser resolves the final URL. An unset or malformed value yields an empty
 * list, so the build fails on the first remote image rather than silently
 * allowing every host — the direction that cannot leak.
 */
function remotePatterns(): NonNullable<NonNullable<NextConfig['images']>['remotePatterns']> {
  const cdn = process.env['NEXT_PUBLIC_CDN_URL'];
  if (cdn === undefined || cdn.length === 0) return [];

  try {
    const url = new URL(cdn);
    return [
      {
        protocol: url.protocol.replace(':', '') as 'http' | 'https',
        hostname: url.hostname,
        ...(url.port === '' ? {} : { port: url.port }),
        pathname: `${url.pathname.replace(/\/+$/u, '')}/**`,
      },
    ];
  } catch {
    return [];
  }
}

const nextConfig: NextConfig = {
  // See the header. The Dockerfile depends on this.
  output: 'standalone',

  /*
   * Build workers for the cores this process may use. Next counts
   * `os.cpus()`, every core on the machine, so on a CI box whose instance is
   * pinned to three of twelve it started eleven workers on three cores
   * (TASK-148). `availableParallelism()` honours the affinity; on a machine
   * with no pinning it is the same number, minus one as Next's own default.
   */
  experimental: { cpus: Math.max(1, availableParallelism() - 1) },

  // CLAUDE.md, Frontend: "typed routes". Stable in Next 16 — `experimental.typedRoutes`
  // is deprecated, and the generated `Route` type is what makes a dead internal
  // link a typecheck failure rather than a 404 somebody finds in production.
  typedRoutes: true,

  // CLAUDE.md, Frontend: "Turbopack + React Compiler on". Stable in Next 16
  // following the compiler's 1.0; it memoises components automatically, which
  // is what keeps the masonry feed (P29) from needing hand-written `memo` calls.
  // Turbopack is the default bundler in 16 and needs no flag.
  reactCompiler: true,

  /*
   * `"use cache"`, `cacheTag` and `cacheLife` (CLAUDE.md, Frontend).
   *
   * Note what this does *not* buy here: a nonce-based CSP forces dynamic
   * rendering, because a static shell is built with no request and its inline
   * bootstrap script would carry no nonce. So `"use cache"` is wired for
   * *data* — see `src/lib/server/cached.ts` — and not for page shells. ADR-035.
   */
  cacheComponents: true,

  images: {
    remotePatterns: remotePatterns(),
    // A profile photo served through the media pipeline is already re-encoded
    // to WebP/AVIF (MED-*); this is what `next/image` may emit on top.
    formats: ['image/avif', 'image/webp'],
    // Next 16 coerces `quality` to the nearest allowed value, so stating the
    // one we use keeps the optimiser's URL space to a single variant.
    qualities: [75],
    // A signed media URL is a capability. Following redirects off-origin would
    // let one become a fetch of somewhere else entirely.
    maximumRedirects: 0,
  },

  // The `x-powered-by` header names the framework and version to anyone asking.
  poweredByHeader: false,

  // A trailing slash changes the URL a signed invitation token is bound to.
  trailingSlash: false,

  // No `eslint` block: `next lint` was removed in Next 16 and `next build` no
  // longer runs a linter, so the option is gone from `NextConfig` too. This
  // repository lints with oxlint (ADR-008), which `pnpm lint` runs.

  typescript: {
    // `pnpm typecheck` is the gate and it runs in CI before the build. Leaving
    // this false would typecheck twice with different settings.
    ignoreBuildErrors: false,
  },
};

export default withNextIntl(nextConfig);
