/**
 * Playwright — P28's three browser-level acceptance criteria.
 *
 * | Spec | Criterion |
 * | --- | --- |
 * | `auth.spec.ts` | register → verify → login → logout |
 * | `csp.spec.ts` | CSP report-only clean on all pages |
 * | `a11y.spec.ts` | axe checks pass on auth pages |
 *
 * ## It runs against the real stack, not a mock
 *
 * `auth.spec.ts` registers a real account against `apps/api` and a real
 * PostgreSQL. A mocked API would prove the forms post and nothing about whether
 * the cookies this app sets are the ones the API issued — which is the entire
 * subject of the criterion.
 *
 * CLAUDE.md: "Never run e2e/migrations against non-local DBs." `webServer`
 * below starts only the *web* app; the API and its stores are the developer's
 * `pnpm infra:up` plus a running `api-core`, and `auth.spec.ts` skips itself
 * with an explanation when it cannot reach one. A criterion that silently
 * passed without an API would be worse than one that says it did not run.
 */

import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env['WEB_E2E_PORT'] ?? 3000);

/**
 * One origin for the app and the browser, by construction.
 *
 * `assertSameOrigin` compares the request's `Origin` against
 * `NEXT_PUBLIC_SITE_URL`, so a suite that browsed `127.0.0.1` while the app was
 * configured for `localhost` had every mutation correctly refused as
 * cross-origin — which looked like a broken CSRF implementation and was not.
 * The `webServer` block below passes this same value into the build.
 */
const BASE_URL = process.env['WEB_E2E_BASE_URL'] ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  // Rows a page caches for hours must exist before the first page renders.
  globalSetup: './e2e/global-setup.ts',
  // A slow step still fails at `expect`'s 10 s. The whole test gets 60 s, as in
  // business: six suites share one CI box, and multi-page specs ran past 30 s
  // under that load (TASK-237).
  timeout: 60_000,
  expect: { timeout: 10_000 },

  // A leftover `.only` in CI is a suite that silently stops covering anything.
  forbidOnly: process.env['CI'] === 'true',
  retries: process.env['CI'] === 'true' ? 2 : 0,

  /*
   * One worker. These specs register accounts and set cookies against a shared
   * API and a shared database; parallel workers would race on the rate limits
   * the API applies per address and per IP — and a flaky auth suite is one
   * nobody trusts when it fails for real.
   */
  workers: 1,

  reporter: process.env['CI'] === 'true' ? [['github'], ['list']] : [['list']],

  use: {
    baseURL: BASE_URL,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
    /*
     * WebKit covers the one class of failure Chromium cannot: Safari's cookie
     * handling. `SameSite=Lax` and `Secure` behave differently there, and this
     * app's whole session model is cookies.
     */
    {
      name: 'webkit',
      use: { ...devices['Desktop Safari'] },
      /*
       * Emulates `prefers-reduced-transparency` through the Chrome DevTools
       * Protocol, which WebKit does not speak (TASK-117v). Left out of the
       * project rather than skipped inside it: CI fails a job on any skipped
       * test (TASK-108h).
       */
      testIgnore: 'glass-fallback.spec.ts',
    },
  ],

  webServer: {
    /*
     * The **standalone** server, not `next dev` and not `next start`.
     *
     * - Not `next dev`, because the CSP differs between the two by design —
     *   development needs `'unsafe-eval'` and inline styles — so testing the
     *   dev server would assert a policy that never ships.
     * - Not `next start`, which prints "does not work with output: standalone"
     *   and serves a different code path from the one deployed.
     *
     * `.next/standalone/apps/web/server.js` with `static` and `public` copied
     * beside it is *exactly* what `infra/docker/web.Dockerfile` assembles and
     * runs, so these specs exercise the artifact that ships rather than a
     * development convenience.
     */
    /*
     * CI builds the app once per run, in its own job, and every shard serves
     * that build (E2E_PREBUILT, ci.yml `e2e-build`, TASK-148): nine builds a
     * run were the shards' slowest step, and on jeiger-ci one outlasted this
     * timeout. Locally it still builds first. Serving alone is seconds, which
     * is all the shorter timeout allows.
     */
    command:
      process.env['E2E_PREBUILT'] === '1'
        ? `node ./scripts/serve-standalone.mjs ${PORT}`
        : `pnpm build && node ./scripts/serve-standalone.mjs ${PORT}`,
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: process.env['CI'] !== 'true',
    timeout: process.env['E2E_PREBUILT'] === '1' ? 60_000 : 180_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      // The app's idea of its own origin, matching what the browser will send
      // as `Origin`. Inlined at build time, which is why it is set on the
      // command that builds rather than only on the one that serves.
      NEXT_PUBLIC_SITE_URL: BASE_URL,
      // P62: where the Play page's socket goes. Inlined at build time too, and
      // folded into the CSP's `connect-src`, so it must be set on the build.
      NEXT_PUBLIC_COLYSEUS_URL: process.env['NEXT_PUBLIC_COLYSEUS_URL'] ?? 'ws://localhost:2567',
      // TASK-252: the dashboard origin `/for-business` links. Read at request
      // time, so the serve command's environment is enough.
      BUSINESS_SITE_URL: process.env['BUSINESS_SITE_URL'] ?? 'http://localhost:3002',
    },
  },
});
