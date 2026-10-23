/**
 * `web-admin` (PDD §16) — the Super Admin console's build configuration.
 *
 * The consumer app's `next.config.ts` adapted rather than shared, for the
 * reason ADR-038 gives: these are separate deployables with separate cookies,
 * separate CSP origins and separate release cadences, and a shared build config
 * would couple two apps' security boundaries to one edit.
 *
 * ## What differs from `apps/web`
 *
 * - **No `next-intl` plugin.** This surface is internal staff tooling, and
 *   CLAUDE.md's "i18n per region" is a *consumer* requirement (feature map §35
 *   Localization covers the public surfaces). A console whose copy is
 *   translated would also make every audit screenshot ambiguous about what the
 *   operator actually saw. PRD §12 records it.
 * - **No `images` block.** Nothing here renders remote media: a user's avatar
 *   is deliberately *not* shown in the support console, which reads a dossier
 *   of facts rather than embedding a CDN URL that would leak the object key
 *   into an operator's browser history. If a console ever needs `next/image`,
 *   it gets `remotePatterns` the same way `apps/web` does.
 *
 * Everything else is identical and identical on purpose — `output: 'standalone'`
 * is what `infra/docker/web.Dockerfile` copies, and the header block is absent
 * here for the same reason it is absent there: the CSP carries a per-request
 * nonce, so it is set in `src/proxy.ts` and the rest of the headers are set
 * beside it rather than split across two files.
 */

import { availableParallelism } from 'node:os';

import type { NextConfig } from 'next';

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

  // CLAUDE.md, Frontend: "typed routes". A dead link in a 200-node navigation
  // tree is a typecheck failure rather than a 404 somebody finds in production,
  // which is the single most useful thing this flag does for `src/lib/nav.ts`.
  typedRoutes: true,

  // CLAUDE.md, Frontend: "Turbopack + React Compiler on". Turbopack is the
  // default bundler in Next 16 and needs no flag.
  reactCompiler: true,

  /*
   * `"use cache"`, `cacheTag` and `cacheLife` (CLAUDE.md, Frontend).
   *
   * As in `apps/web` the nonce-based CSP forces dynamic rendering, so this buys
   * cached *data* rather than cached page shells. In this app almost nothing is
   * cacheable anyway: a console showing a stale flag state after somebody
   * toggled it is worse than a console that is slightly slower. ADR-038.
   */
  cacheComponents: true,

  // The `x-powered-by` header names the framework and version to anyone asking.
  poweredByHeader: false,

  // A trailing slash changes the URL, and `src/lib/nav.ts` matches on exact
  // paths.
  trailingSlash: false,

  typescript: {
    // `pnpm typecheck` is the gate and it runs in CI before the build.
    ignoreBuildErrors: false,
  },
};

export default nextConfig;
