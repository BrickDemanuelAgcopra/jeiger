- [x] TASK-028 · 2026-09-11 · AUTH-1, AUTH-2, AUTH-3, AUTH-4, AUTH-5, PLAN-2 · 62 new files + 12 edited, listed below · all four acceptance criteria executed in a real browser; `pnpm lint typecheck build test` green (80 web unit tests, 3 787 api, 982 contracts, 223 ui, 60 config); 60 Playwright tests across Chromium and WebKit; 597 integration tests still green

  **Prompt:** P28 · **Commits:** `f866280` chore(deps,config), `7f800b8` fix(ui), `c4350d6` feat(web) boundary, `6e0c089` feat(web) BFF + actions, `4dd4d2a` feat(web) pages, `556871c` test(web), `ccdadf2` build(infra,ci), and this entry's own docs commit. · **Requirements:** `AUTH-1` (register by email/phone, social, CAPTCHA), `AUTH-2` (login/logout/session), `AUTH-3` (verification, password reset), `AUTH-4` (passkeys), `AUTH-5` (2FA, Date Mode) · **Design:** CLAUDE.md (Frontend), PDD §2, §6, §16 · Feature map §0, §1 · **ADR-035**

  **The four acceptance criteria, executed**

  1. **Playwright: register → verify → login → logout.** `e2e/auth.spec.ts`, against a real `apps/api` and a real PostgreSQL — nothing mocked, because the criterion is about whether the cookies this app sets are the ones the API issued. Asserts `jg_at` is `HttpOnly` and `SameSite=Lax`, `jg_rt` is scoped to `Path=/api/auth`, neither is visible to `document.cookie`, and both are gone after sign-out. The verify step asserts what it can reach without a mailbox (the resend path, and that an invalid token is refused); consuming a real token needs the Mailpit sink and is PRD §12.
  2. **Only `NEXT_PUBLIC_*` in the client bundle.** `test/bundle/client-env.test.ts` greps the **built** `.next/static` chunks — the files a visitor can actually download — for `CSRF_SECRET`, `API_INTERNAL_URL` and `OTEL_SERVICE_NAME`, plus a structural check that no non-public `process.env.X` survives. A source-level check would miss it entirely: the leak would be a build-time substitution, not a line of code. Runs in CI after the build step.
  3. **CSP report-only clean on all pages.** `e2e/csp.spec.ts` loads all eight signed-out routes in a real browser and fails on a single `securitypolicyviolation` event; `auth.spec.ts` covers `/settings`, the only signed-in route. Also asserts the policy is Report-Only, carries a nonce and `'strict-dynamic'`, mints a **different** nonce per request, and that the six other security headers are present.
  4. **axe passes on the auth pages.** `e2e/a11y.spec.ts`, WCAG 2.1 A + AA on seven pages, plus four checks axe cannot make: the skip link is the first focusable element and its target exists, every page has exactly one `<h1>`, focus is visible, and every control has an accessible name.

  **Executed output**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total   (0 warnings, 0 errors)
  $ pnpm typecheck       Tasks: 13 successful, 13 total
  $ pnpm build           Tasks:  6 successful,  6 total
  $ pnpm test            @jeiger/config    Tests   60 passed (60)
                         @jeiger/contracts Tests  982 passed (982)
                         @jeiger/ui        Tests  223 passed (223)
                         @jeiger/web       Tests   80 passed (80)
                         @jeiger/api       Tests 3787 passed | 1 skipped (3788)

  $ pnpm --filter @jeiger/web test:bundle
                         Test Files  1 passed (1)
                         Tests       7 passed (7)

  $ pnpm --filter @jeiger/web test:e2e        # chromium + webkit, real API
                         60 passed (2.0m)

  $ pnpm --filter api test:integration
                         Test Files  29 passed (29)
                         Tests      597 passed | 6 skipped (603)
  ```

  One Playwright test is marked `test.fail()` and reports as an expected failure: the palette's contrast defect (below). The 6 skipped integration tests are P26's live-Stripe file, unchanged.

  **What was built**

  `apps/web` is a Next.js 16 App Router app — Turbopack, React Compiler, typed routes,
  `output: 'standalone'`, `cacheComponents`. `proxy.ts` mints a CSP nonce and a CSRF token,
  applies six security headers and redirects on session presence. `lib/server/*` is the only
  code that reads a token, every module marked `import 'server-only'`. Eight BFF route
  handlers, nine Server Actions, seven auth pages, the `(consumer)` shell with a settings
  page and the Date Mode toggle, `useCan()`/`<Gate>` over the contracts SDK, and next-intl
  with two catalogues and a region→currency/timezone table.

  **Design decisions that are not transcribed from a document**

  - **`taint` deferred; `server-only` is the boundary.** The flag switches the App Router to
    React's experimental channel, which loses against CLAUDE.md's latest-stable rule.
    Confirmed with the user. PRD §12 question 114.
  - **The CAPTCHA provider reaches the browser as `NEXT_PUBLIC_*`**, because no API endpoint
    exposes `security.captcha_provider`. Confirmed with the user. PRD §12 question 115.
  - **`Secure` is decided by the site URL's scheme, not by `NODE_ENV`.** A browser discards a
    `Secure` cookie over plain HTTP, so a production build on the local compose stack set a
    session cookie the browser never kept. Found by the e2e suite.
  - **Credential endpoints get a 20-second timeout.** At 10s the API _completed_ a
    registration while the web app aborted — an account its owner could not reach.
  - **The CSP is Report-Only with a nonce, which forces dynamic rendering.** Every route is
    blocking (`instant = false`, declared once in the root layout) and `"use cache"` caches
    _data_ rather than page shells. PRD §12 questions 118–119.
  - **Two message catalogues, no locale in the URL.** Translated copy is content; an
    invitation token is bound to a path. PRD §12 question 116.

  **Four defects found in code this task consumes**

  1. **`packages/ui`: thirteen components used hooks or inline handlers with no
     `'use client'`.** jsdom never enforces the RSC boundary, so the package's own suite
     could not see it and `apps/web` was the first consumer to fail. Fixed, plus
     `test/use-client-boundary.test.ts` so it cannot regress.
  2. **`packages/ui`: no `sideEffects` declaration**, so `sonner` reached every consumer's
     initial chunk and injected a stylesheet and a `Function('')` probe — two CSP violations
     on every page, for a component nothing rendered. Fixed with `"sideEffects": ["**/*.css"]`.
  3. **`packages/config/tsconfig/next.json` extended `react.json`**, inheriting a `rootDir`
     that resolves into `packages/config` and failing every file with TS6059. Now extends
     `base.json`; P31 and P33 inherit the fix.
  4. **The JEIGER palette does not meet WCAG 2.1 AA**, which CLAUDE.md requires. Measured by
     axe in a real browser: the brand orange gives **4.15:1** on the primary button and
     **3.98:1** for body links, against 4.5:1. jsdom cannot evaluate colour, so axe silently
     skips the rule in `packages/ui`'s audit. Darkening a brand colour is a design decision,
     so it is recorded rather than changed — PRD §12 question 117 — and tracked by a
     `test.fail()` test that flips to an _unexpected pass_ when somebody fixes it.

  **Two bugs in my own code that only the browser found**

  - **CSRF was minted in a layout**, and a page render may not set a cookie. Every page threw
    into its error boundary; the CSP spec caught it by seeing the loading fallback instead of
    the page. Minting moved to `proxy.ts`.
  - **The CSP request header must be the canonical name** even though the browser receives
    Report-Only: Next parses `Content-Security-Policy` off the request to extract the nonce,
    and given only the Report-Only name it emitted unnonced script tags.

  **Files — 62 new**

  - Config: `next.config.ts`, `postcss.config.mjs`, `vitest.config.ts`, `playwright.config.ts`,
    `scripts/serve-standalone.mjs`.
  - Security: `src/proxy.ts`, `lib/security/{csp,headers,csrf-token}.ts`,
    `lib/{cookies,csrf-field,routes,viewer,zod-config}.ts`, `lib/client/csrf-client.ts`.
  - Server seam (all `server-only`): `lib/server/{env,api-client,session,csrf,can,cached,bff,taint}.ts`.
  - BFF: `app/api/health`, `app/api/auth/{login,logout,refresh,register,passkey,oauth/[provider]}`,
    `app/api/v1/me/can`, `app/api/csp-report`, `app/.well-known/{apple-app-site-association,assetlinks.json}`.
  - Actions: `actions/{action-result,auth.actions,mode.actions}.ts`.
  - i18n: `i18n/{request,locales}.ts`, `messages/{en,es}.json`.
  - App: root `layout.tsx`, `globals.css`, `error.tsx`, `global-error.tsx`, `not-found.tsx`,
    `(auth)/` layout + six pages, `(consumer)/` layout + home + settings.
  - Components: `a11y/skip-link`, `theme-script`, `page-skeleton`, `rich-text`,
    `can/{can-provider,use-can,gate}`, `auth/{login-form,register-form,phone-otp-form,mfa-form,
passkey-button,social-buttons,captcha-field,form-parts,password-forms,resend-verification}`,
    `session/{session-refresher,sign-out-button}`, `settings/date-mode-toggle`.
  - Tests: `test/setup.ts`, `test/stubs/server-only.ts`, `test/unit/{csp,csrf,routes,locales,
rich-text,gate}`, `test/bundle/client-env`, `e2e/{auth,csp,a11y}.spec.ts`,
    `e2e/support/{api,csp}.ts`; `packages/ui/test/use-client-boundary.test.ts`.
  - `docs/adr/ADR-035-web-consumer-shell.md`.

  **Files — 12 edited**

  `apps/web/{package.json,tsconfig.json,README.md,.env.example}`;
  `packages/config/src/env.schema.ts` (the two CAPTCHA vars),
  `packages/config/tsconfig/next.json`, `packages/config/test/env.schema.test.ts`;
  `packages/ui/package.json` (`sideEffects`) and 14 component files (`'use client'`);
  `infra/docker/images.json` and `docker-compose.apps.yml` (web-consumer is buildable);
  `apps/api/test/infra/dockerfiles.test.ts`; `.github/workflows/ci.yml`;
  `docs/JEIGER_PRD.md` (questions 114–120); `docs/adr/README.md`.

  **Known and accepted**

  - **No route is prefetched as a static shell**, the cost of the nonce. `experimental.sri`
    would buy it back; PRD §12 question 118.
  - **There is no `app/loading.tsx`**: Next 16.3.4 emits the loading boundary's chunk without
    a nonce. `<PageSkeleton>` inside a page's own `<Suspense>` keeps the capability. Verified
    by removing the file and watching the violation disappear. PRD §12 question 119.
  - **WebKit reports one `style-src-elem` violation to `/api/csp-report` on `/` that the
    in-page listener does not see.** The collector is doing its job; a violation that
    precedes the init script cannot reach a DOM listener. Recorded rather than suppressed.
  - **`/api/csp-report` can be flooded by anybody** — inherent to a mechanism browsers post
    to unauthenticated. Bounded, truncated, fixed fields, `script-sample` ignored. PRD §12
    question 120.
  - **The e2e suite needs the API for `auth.spec.ts`** and skips with instructions when it is
    absent, rather than mocking. `csp.spec.ts` and `a11y.spec.ts` need only the web app.
  - **The coverage floor is still failing and was before this task.** P25 recorded it; P26 and
    P27 did not re-measure and this task did not either. `apps/web` ships 80 unit tests and 60
    browser tests. Restoring the gate is P35's.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds.
    Unchanged since TASK-001.
