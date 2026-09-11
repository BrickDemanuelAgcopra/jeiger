# ADR-035 — The consumer web shell: the session, the CSP and the `can()` client

**Status:** Accepted · **Date:** 2026-09-11 · **Prompt:** P28 · TASK-028
**Requirements:** `AUTH-1`, `AUTH-2`, `AUTH-3`, `AUTH-4`, `AUTH-5`, `PLAN-2` · **Design:** CLAUDE.md (Frontend), PDD §2, §6, §16 · Feature map §0, §1

## Context

`apps/web` was the P01 scaffold — one `src/index.ts` exporting a string.
Everything it needed already existed and was unused: `packages/ui` ships 32
components, `@jeiger/config` ships the Tailwind preset and `webEnvSchema`,
`@jeiger/contracts` ships `createEntitlementClient`, and `apps/api` ships every
auth route. `infra/docker/web.Dockerfile` was written in P06 against an app that
did not exist and named what P28 must provide: `output: 'standalone'`, a `build`
script, `proxy.ts` rather than `middleware.ts`, a `public/` directory and an
`/api/health` route.

Three later prompts copy whatever shape this one sets — P29's masonry and
business pages, P30's profile and messaging, and by pattern P31 and P33 for the
other two Next apps. So the deliverable is less "some pages" than **how a page
reads a session, how a mutation is authorised, how a capability is gated, how a
cookie is set, and how a test proves each**.

## Decision

### 1. The browser never holds a token, and the compiler enforces it

The access token is an `HttpOnly` cookie. `lib/server/*` is the only code that
reads it, and every module there begins `import 'server-only'` — a Client
Component that imports one fails `next build`, which CI runs on every push.

`Viewer` is the only session shape that may cross to the client: no token, no
email, no phone, no session id. `writeSession` takes the API's
`AuthSessionResponse` and returns a `Viewer`, so there is no code path that
*could* hand a caller a token to forward.

**`experimental.taint` is deliberately not enabled.** CLAUDE.md names `taint`,
but Next's own docs say the flag "also enables the React `experimental` channel
for the `app` directory" and that it is "not recommended for production", which
loses against CLAUDE.md's own "install anything but the latest stable". React's
documentation also positions taint as a second line rather than the boundary:
"Do not rely on the taint API as your only mechanism." `lib/server/taint.ts`
holds the call sites behind one boolean. Confirmed with the user; PRD §12 Q114.

### 2. Authorisation happens twice, and neither time is in the proxy

`proxy.ts` checks whether a session cookie **exists** and redirects. It does not
verify the token, call the API or read a claim — that is a *routing* decision,
and a database round trip at the edge would re-make an assertion the page and
the API both have to make anyway.

The page reads the session server-side; the API re-runs the whole `can()`
pipeline behind `@Requires()`. A forged cookie therefore buys a rendered page
frame whose every request 401s, not access.

### 3. CSRF is a *signed* double-submit, minted in the proxy

`SameSite=Lax` covers the cross-site subrequest but is sent on a cross-site
top-level navigation — which is what an attacker's `<form method="post">`
becomes. Next checks `Origin` for Server Actions; a BFF route handler has no
such check and this app has several. So both: an `Origin` check and a token.

Signing matters. A bare double-submit trusts that an attacker cannot *write* the
cookie, and on a shared registrable domain they can. The token is
`<random>.<hmac>` over `CSRF_SECRET`, so a forged pair that agrees with itself
still fails — asserted directly in `test/unit/csrf.test.ts`.

**It is minted in `proxy.ts`** because a page render may not set a cookie; Next
raises "Cookies can only be modified in a Server Action or Route Handler". The
first implementation minted it in a layout and every page threw into its error
boundary, which `e2e/csp.spec.ts` caught by seeing the loading fallback instead
of the page.

### 4. `Secure` is decided by the scheme, not by `NODE_ENV`

A browser silently **discards** a `Secure` cookie delivered over plain HTTP. A
production build on `http://127.0.0.1:3000` — which is both the local compose
stack and Playwright's `webServer` — therefore sets a session cookie the browser
never keeps, and every later request looks signed-out with no error anywhere.

`cookiesAreSecure(siteUrl)` reads the app's own origin instead. HTTPS in
production sets `Secure`; plain HTTP anywhere does not; an unparseable value errs
toward `Secure`, which fails visibly rather than shipping an insecure cookie.

### 5. The CSP is Report-Only with a nonce, and that forces dynamic rendering

P28's criterion is "CSP report-only clean on all pages", which is also how a
strict policy is rolled out without an outage: violations reach
`/api/csp-report` and nothing breaks.

The consequence is not optional. Next extracts the nonce from the CSP header and
stamps it on its own tags during **server rendering**; a statically prerendered
shell is built with no request, so its bootstrap script would carry no nonce.
This app is authenticated and personalised anyway, so the root layout reads the
nonce and declares `instant = false` for the whole tree.

Four subtleties, each of which cost a failing test to find:

- **The request header must be the canonical name.** Next parses
  `Content-Security-Policy` off the request to extract the nonce. Given only the
  Report-Only name it emits unnonced tags and every page reports.
- **`style-src-attr` is separate.** A nonce cannot authorise a `style="…"`
  attribute, and Radix and React both write them at runtime. `style-src` stays
  nonce-only, so an injected `<style>` *block* is still reported.
- **`upgrade-insecure-requests` is omitted** while Report-Only, because browsers
  ignore it there and say so in the console. HSTS does the real work.
- **There is no `app/loading.tsx`.** Next 16.3.4 emits the loading boundary's
  chunk without a nonce. `<PageSkeleton>` inside a page's own `<Suspense>` is
  nonce-clean; PRD §12 Q119 carries restoring the route-level boundary.

### 6. `"use cache"` caches data, not page shells

Which follows from §5: there are no static shells to cache. `lib/server/cached.ts`
holds the anonymous reads — the OAuth provider list, public flag evaluation —
with an explicit `cacheLife` per scope and a `cacheTag` for `updateTag` to
invalidate. A `"use cache"` scope cannot read `cookies()` or `headers()`, and
that failure is at *runtime* on a dynamic route, so everything cached here is
anonymous by construction.

### 7. The `can()` client is the contracts SDK, bound twice

`createEntitlementClient` is transport-free by design. `lib/server/can.ts` binds
it to the internal API URL and a bearer token, scoped per request with
`React.cache` — a module-level singleton would share its 30-second memo *across
users*, answering one person's entitlements for another. `CanProvider` binds the
same SDK to `/api/v1/me/can`, one narrow BFF route rather than a catch-all
proxy, which would hand the browser the whole authenticated API surface with
this app's credentials.

`<Gate>` fails closed: hidden until the answer arrives, hidden when the request
fails, and `upgrade` only for `plan` and `quota` — the two denials a user can act
on.

### 8. `zod` runs jitless in the browser

Zod 4 compiles hot schemas with `new Function`, which a `script-src` without
`'unsafe-eval'` reports. Its own config documents the escape hatch, and
`lib/zod-config.ts` sets it — imported **first**, before `@jeiger/contracts`,
because ES modules evaluate in import order and that module constructs its
schemas at evaluation time.

### 9. The e2e suite runs the artifact that ships

`scripts/serve-standalone.mjs` assembles `.next/standalone` with `static` and
`public` beside it — exactly what `web.Dockerfile` does — rather than
`next start`, which prints "does not work with output: standalone".

`auth.spec.ts` runs against a real API and a real PostgreSQL, and **skips with
instructions** when they are absent. A mocked API would prove the forms post and
nothing about whether the cookies this app sets are the ones the API issued,
which is the entire subject of the criterion.

## Consequences

- **No route is prefetched as a static shell.** The cost of the nonce. For an
  app whose every page is personalised the saving was small; `experimental.sri`
  would buy it back with hash-based CSP and is PRD §12 Q118.
- **Credential endpoints get a 20-second timeout, not 10.** Argon2id is
  deliberately expensive. At 10s the API *completed* a registration while the
  web app aborted — leaving an account its owner could not reach, with a generic
  error. The worst failure mode available, and only visible end to end.
- **Three defects were found in packages this task consumes, and two were
  fixed here:** `packages/ui` had thirteen components using hooks or inline
  handlers with no `'use client'` (jsdom never enforces the boundary, so its own
  suite could not see it — now guarded by `test/use-client-boundary.test.ts`),
  and no `sideEffects` declaration, so `sonner` reached every consumer's initial
  chunk and injected a stylesheet. The third is §below.
- **The JEIGER palette does not meet WCAG 2.1 AA**, which CLAUDE.md requires.
  The brand orange gives 4.15:1 on the primary button and 3.98:1 for body links
  against a 4.5:1 threshold. jsdom cannot evaluate colour, so axe silently skips
  the rule in `packages/ui`'s own audit and P28 is the first thing to measure
  it. Fixing it means darkening a brand colour — a design decision, not an
  engineering one — so it is recorded rather than changed, and tracked by a
  `test.fail()` test that flips to an unexpected pass when somebody fixes it.
  PRD §12 Q117.
- **`packages/config/tsconfig/next.json` now extends `base.json`.** It extended
  `react.json`, inheriting a `rootDir` that resolves into `packages/config`, and
  failed every file with TS6059. P31 and P33 inherit the fix.
- **WebKit reports one `style-src-elem` violation to the collector on `/` that
  the DOM event does not surface.** The report endpoint is doing its job; the
  spec's in-page listener cannot see a violation that precedes it. Recorded
  rather than suppressed.
- **Two message catalogues ship, not eight.** Translated copy is content, like
  `notification_templates`. English and Spanish prove the mechanism; PRD §12
  Q116 carries which languages the platform actually needs.

## References

- CLAUDE.md (Frontend); PDD §2, §6 (`can()`), §16 (deployables)
- Feature map §0 (unified architecture), §1 (authentication and sessions)
- PRD §12 Q114–Q120
- ADR-012 (design system — the consumption rules this app follows)
- ADR-017 (sessions as reuse-detected refresh families)
- `apps/web/README.md`
