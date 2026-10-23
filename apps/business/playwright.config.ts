/**
 * Playwright — P33's two browser-level acceptance criteria.
 *
 * | Spec | Criterion |
 * | --- | --- |
 * | `claim-to-masonry.spec.ts` | claim → add product → mark venue-capable → the product is in the consumer masonry and the listing is in the venue search |
 * | `billing-only.spec.ts` | a Billing Only role cannot edit the listing |
 * | `a11y.spec.ts` | axe checks pass on every dashboard screen |
 * | `csp.spec.ts` | the report-only policy is clean across the navigation tree |
 *
 * ## It runs against the real stack, not a mock
 *
 * The first criterion is end to end by definition: the dashboard writes through
 * `POST /businesses/:id/products`, the product is indexed into the masonry
 * feed, and the **public, unauthenticated** `/feed/masonry` and
 * `/businesses/venues` have to answer differently afterwards. A mocked API
 * would assert that a form posts and nothing about the thing being claimed.
 *
 * CLAUDE.md: "Never run e2e/migrations against non-local DBs." `webServer`
 * below starts only this app; the API, PostgreSQL and Redis are the developer's
 * `pnpm infra:up` plus a running `api-core`, and `e2e/support/fixtures.ts`
 * refuses to seed against anything but a local database — then skips the spec
 * with the exact commands rather than failing it. A criterion that silently
 * passed without an API would be worse than one that says it did not run.
 */

import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env['BUSINESS_E2E_PORT'] ?? 3002);

/**
 * One origin for the app and the browser, by construction.
 *
 * `assertSameOrigin` compares the request's `Origin` against
 * `NEXT_PUBLIC_SITE_URL`; a suite that browsed `127.0.0.1` while the app was
 * built for `localhost` has every mutation correctly refused as cross-origin,
 * which looks like a broken CSRF implementation and is not. P28 lost an
 * afternoon to it, so the `webServer` block below passes this same value into
 * the build.
 */
const BASE_URL = process.env['BUSINESS_E2E_BASE_URL'] ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },

  // A leftover `.only` in CI is a suite that silently stops covering anything.
  forbidOnly: process.env['CI'] === 'true',
  retries: process.env['CI'] === 'true' ? 2 : 0,

  /*
   * One worker. These specs seed accounts, approve submissions and publish
   * products into a feed the other specs read; two workers would race on the
   * masonry seed and on the shared taxonomy. Serial is not a performance
   * compromise here, it is the only correct setting.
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
    { name: 'chromium', use: { ...devices['Desktop Chrome'] } },
    /*
     * WebKit covers the one class of failure Chromium cannot: Safari's cookie
     * handling. `SameSite=Lax` and `Secure` behave differently there, and this
     * app's whole session model is cookies.
     */
    { name: 'webkit', use: { ...devices['Desktop Safari'] } },
  ],

  webServer: {
    /*
     * The **standalone** server — exactly what `infra/docker/web.Dockerfile`
     * assembles and runs. Not `next dev` (its CSP differs by design, so the
     * spec would assert a policy that never ships) and not `next start` (which
     * prints "does not work with output: standalone" and serves a different
     * code path from the deployed one).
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
    timeout: process.env['E2E_PREBUILT'] === '1' ? 60_000 : 240_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      // The app's idea of its own origin, matching what the browser will send
      // as `Origin`. Inlined at build time, which is why it is set on the
      // command that builds rather than only on the one that serves.
      NEXT_PUBLIC_SITE_URL: BASE_URL,
    },
  },
});
