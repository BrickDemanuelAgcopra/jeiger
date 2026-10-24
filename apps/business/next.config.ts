/**
 * `web-business` (PDD §16) — the Business / Organizer dashboard's build
 * configuration.
 *
 * P28's consumer config adapted rather than shared, for the reason ADR-038
 * gives and ADR-040 repeats: these are separate deployables with separate
 * cookies, separate CSP origins and separate release cadences, and a shared
 * build config would couple three apps' security boundaries to one edit.
 *
 * ## What it shares with `apps/web` and why
 *
 * - **`images.remotePatterns`.** Unlike `apps/admin`, this surface genuinely
 *   renders user media: a product's photos, the gallery, an owner portrait.
 *   The allow-list is derived from `NEXT_PUBLIC_CDN_URL` the same way, and an
 *   unset value yields an **empty** list so the build fails on the first remote
 *   image rather than silently allowing every host.
 * - **`next-intl`.** Feature map §35's localisation is a customer-facing
 *   requirement and a business owner is a customer. The prompt's "dashboard
 *   language" is this plugin plus `src/i18n/`; `apps/admin` deliberately has
 *   neither, because a translated audit screenshot is an ambiguous one.
 *
 * ## What is deliberately absent
 *
 * **A `headers()` block.** The CSP carries a per-request nonce and a static
 * header table cannot, so every header is set in `src/proxy.ts`. Splitting them
 * would be two places to audit, and this app's policy is the one that had to be
 * widened for Stripe.
 *
 * **`experimental.taint`.** P28's argument, unchanged: the flag also switches
 * the `app` directory to React's experimental channel, which loses against
 * CLAUDE.md's "install anything but the latest stable". The boundary is
 * enforced by `server-only` imports and by return types that cannot carry a
 * token, and `test/unit/server-boundary.test.ts` walks the import graph.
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
 * list — the direction that cannot leak.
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
  // `infra/docker/web.Dockerfile` copies `.next/standalone`. Without this the
  // `COPY` fails — loudly, which is the right outcome.
  output: 'standalone',

  /*
   * Build workers for the cores this process may use. Next counts
   * `os.cpus()`, every core on the machine, so on a CI box whose instance is
   * pinned to three of twelve it started eleven workers on three cores
   * (TASK-148). `availableParallelism()` honours the affinity; on a machine
   * with no pinning it is the same number, minus one as Next's own default.
   */
  experimental: { cpus: Math.max(1, availableParallelism() - 1) },

  // CLAUDE.md, Frontend: "typed routes". The dashboard's navigation is derived
  // from `src/lib/nav.ts` and every link is `/b/[businessId]/…`; a dead one is
  // a typecheck failure rather than a 404 an owner finds.
  typedRoutes: true,

  // CLAUDE.md, Frontend: "Turbopack + React Compiler on". Turbopack is the
  // default bundler in Next 16 and needs no flag.
  reactCompiler: true,

  /*
   * `"use cache"`, `cacheTag` and `cacheLife` (CLAUDE.md, Frontend).
   *
   * As in the other two apps the nonce-based CSP forces dynamic rendering, so
   * this buys cached *data* rather than cached page shells. Very little here is
   * cacheable anyway: a dashboard showing yesterday's inbox or a product whose
   * price somebody just changed is worse than a slightly slower one.
   */
  cacheComponents: true,

  images: {
    remotePatterns: remotePatterns(),
    // Product and gallery media is already re-encoded to WebP/AVIF by the
    // pipeline (MED-*); this is what `next/image` may emit on top.
    formats: ['image/avif', 'image/webp'],
    qualities: [75],
    // A signed media URL is a capability. Following redirects off-origin would
    // let one become a fetch of somewhere else entirely.
    maximumRedirects: 0,
  },

  // The `x-powered-by` header names the framework and version to anyone asking.
  poweredByHeader: false,

  // A trailing slash changes the URL, and `src/lib/nav.ts` matches exact paths.
  trailingSlash: false,

  typescript: {
    // `pnpm typecheck` is the gate and it runs in CI before the build.
    ignoreBuildErrors: false,
  },
};

export default withNextIntl(nextConfig);
