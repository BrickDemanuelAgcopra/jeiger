/**
 * Playwright — P31's three browser-level acceptance criteria.
 *
 * | Spec | Criterion |
 * | --- | --- |
 * | `flags.spec.ts` | toggle a flag in the console, `/flags/evaluate` changes |
 * | `config.spec.ts` | edit a config value, the audit viewer shows the diff |
 * | `readonly.spec.ts` | a Read-only Auditor sees a read-only UI |
 * | `a11y.spec.ts` | axe checks pass on the console's own pages |
 * | `csp.spec.ts` | CSP report-only clean across the navigation tree |
 *
 * ## It runs against the real stack, not a mock
 *
 * The first criterion is end to end by definition: the console writes through
 * `/admin/flags`, which busts a Redis cache, and the *public* `/flags/evaluate`
 * has to answer differently afterwards. A mocked API would assert that a form
 * posts and nothing about the thing being claimed.
 *
 * CLAUDE.md: "Never run e2e/migrations against non-local DBs." `webServer`
 * below starts only this app; the API, PostgreSQL and Redis are the developer's
 * `pnpm infra:up` plus a running `api-core`, and `e2e/support/fixtures.ts`
 * refuses to seed against anything but a local database — then skips the spec
 * with the exact commands rather than failing it. A criterion that silently
 * passed without an API would be worse than one that says it did not run.
 */

import { defineConfig, devices } from '@playwright/test';

const PORT = Number(process.env['ADMIN_E2E_PORT'] ?? 3003);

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
const BASE_URL = process.env['ADMIN_E2E_BASE_URL'] ?? `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  // A slow step still fails at `expect`'s 10 s. The whole test gets 60 s, as in
  // business: six suites share one CI box, and multi-step specs ran past 30 s
  // under that load (TASK-237).
  timeout: 60_000,
  expect: { timeout: 10_000 },

  // A leftover `.only` in CI is a suite that silently stops covering anything.
  forbidOnly: process.env['CI'] === 'true',
  retries: process.env['CI'] === 'true' ? 2 : 0,

  /*
   * One worker. These specs toggle a shared feature flag and write shared
   * config rows, and two workers would race on global state — the flag one spec
   * turned on is the flag another spec is asserting off. Serial is not a
   * performance compromise here, it is the only correct setting.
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
    timeout: process.env['E2E_PREBUILT'] === '1' ? 60_000 : 180_000,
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
