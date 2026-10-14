# Production hardening — security audit (TASK-109a)

**Date:** 2026-10-14 · **Scope:** P109's security-audit slice — `pnpm audit` and container image scans clean,
CSP in enforce mode, OWASP ASVS 4.0.3 Level 2 and OWASP MASVS v2 executed with fixes. Secrets rotation and the
DR drills are TASK-109(b); NFR measurement is TASK-109(c). **Refs:** PRD §8, PDD §15/§16/§20, CLAUDE.md
(Security & infrastructure), `docs/security/phase1-review.md` (the Phase 1 ASVS review this one re-runs).

The fixes the checklists found are split across two pull requests by the owner's decision (2026-10-14):
**109(a)** shipped the image scan and its fixes, the enforced CSP and this record; **109(a2)** shipped the
application fixes in §4 and §5, each with its own test.

## 1. Dependencies (`pnpm audit`)

`pnpm audit --audit-level=high` passes on the branch (2026-10-14): 10 advisories, 8 moderate and 2 high, both
highs on the accepted list (`package.json` `pnpm.auditConfig.ignoreGhsas`, four GHSAs, each with its row and
reachability in `docs/security/dependency-exceptions.md`). CI runs the same command (`ci.yml`, job `audit`).

## 2. Container images (Trivy)

**How.** Trivy **v0.75.0**, installed from the release tarball held to its published checksum
(`c6e65abd…b3f3f`), and that tarball's cosign bundle verified against Trivy's own release workflow
(`cosign verify-blob --certificate-identity-regexp '^https://github.com/aquasecurity/trivy/.github/workflows/.+@refs/tags/v0.75.0$'`
→ `Verified OK`). No `trivy-action`: its tags were all re-published on 2026-03-20. Policy: `--scanners vuln
--severity HIGH,CRITICAL --ignore-unfixed --exit-code 1` — a build fails on a HIGH or CRITICAL **that has a
fix**, because that is the set this repository can act on.

**Gate.** `ci.yml`, job `images`: every image in `infra/docker/images.json` is built, loaded and scanned; the
database is cached per day. `apps/api/test/infra/workflows.test.ts` holds the step and the checksum line.

**Before → after** (all eight release images built locally from this branch and scanned the same way):

| Image                                            | Before (24.20.0 base): HIGH+CRIT / fixable | After: HIGH+CRIT / fixable | CRITICAL left (all unfixed upstream)                                                                                                                                                          |
| ------------------------------------------------ | ------------------------------------------ | -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| api-core, notification-worker, indexer, colyseus | 81 / 31                                    | 49 / **0**                 | zlib1g CVE-2023-45853 (`will_not_fix`)                                                                                                                                                        |
| api-worker                                       | 276 / 31                                   | 244 / **0**                | zlib1g as above; ffmpeg's libraries: libaom3 CVE-2023-6879, libmbedcrypto7 CVE-2025-47917 (`end_of_life`), CVE-2026-34873, CVE-2026-34875, libglib2.0-0 CVE-2026-58016, libxml2 CVE-2026-6653 |
| web-consumer, web-business, web-admin            | 68 / 18                                    | 49 / **0**                 | zlib1g as above                                                                                                                                                                               |

**What the fixable ones were, and the fix** (`infra/docker/*.Dockerfile`, held by
`apps/api/test/infra/dockerfiles.test.ts`, mutation-checked):

- **Debian packages behind their security updates** (perl-base → `5.36.0-7+deb12u4`, three of them CRITICAL;
  libpcre2-8-0 → `10.42-1+deb12u2`). The base moved to `node:24.21.0-bookworm-slim@sha256:d6aa754f…` and the
  shipped stage runs `apt-get upgrade`, so a Debian fix lands at the next build rather than at the next
  upstream image. The cost: an image's Debian patch level depends on **when** it was built, not only on the
  digest-pinned base — so two builds of one commit can differ, including the per-environment web builds of a
  single release (staging's and prod's `web-*` images are built separately, ADR-046).
- **npm's own bundled dependencies** (brace-expansion, undici, tar, ip-address) under
  `/usr/local/lib/node_modules/npm`. The process is `node`; npm, npx, corepack and yarn are removed from the
  shipped stage.
- **TypeScript 7's native compiler** (a Go binary, 13 Go stdlib CVEs) in api and colyseus `node_modules`:
  `typescript` is an optional peer resolved into production dependencies (`@nestjs/swagger`, `cosmiconfig`
  via `mjml`, `@colyseus/schema`). `require('typescript')` loads `lib/version.cjs` and nothing at runtime
  spawns `tsc`, so the platform packages are removed after `pnpm deploy`.

**Residual risk.** The unfixed rows are Debian's (util-linux, ncurses, systemd libs, zlib's `will_not_fix`
minizip CVE — the app does not use minizip) and, in `api-worker` only, ffmpeg's codec stack, which is the
price of transcoding (MED-1) and runs only in the worker on uploaded video after magic-byte validation. A
distroless or Chainguard runtime base would remove most of the first group; that is a base-image change with
its own risks (no shell for the healthcheck `node -e`, the ffmpeg install) and is recorded as a follow-up, not
done here.

## 3. Content Security Policy — enforcing

**Decided (owner, 2026-10-14):** PRD §12 q118 (promote now, with a rollback), q447 (admin `img-src` gains the
storage origin), q161 (investigate, then decide — see below).

- All three apps send `Content-Security-Policy` (`lib/security/csp.ts` → `cspResponseHeader`).
  **Rollback without a code change (TASK-109a2):** set `cspReportOnly: true` on the affected web
  deployable in `infra/helm/jeiger/values-<env>.yaml` (`deployables.<web-…>.cspReportOnly`) and release it
  through `deploy.yml` like any values change — the chart then writes `CSP_REPORT_ONLY: "true"` into that
  deployable's ConfigMap, and the key is absent otherwise (`helm-chart.test.ts`). Not `kubectl set env`: the
  prod operator has no cluster write, and a hand-set variable would be reset by the next release anyway.
  Violations reach `/api/csp-report` in both modes.
- `upgrade-insecure-requests` is added only when enforcing **and** `NEXT_PUBLIC_SITE_URL` is `https:`.
- Admin `img-src` admits `NEXT_PUBLIC_CDN_URL`'s origin (q447: the moderation queue and verification evidence
  are signed storage URLs); web-admin's ConfigMap now carries `NEXT_PUBLIC_CDN_URL` (Helm snapshots updated).

**Evidence** (local, production builds, 2026-10-14, enforcing):

| Suite                                                                           | Chromium                                                                          | WebKit |
| ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------ |
| `apps/web/e2e/csp.spec.ts` (21 routes incl. the 404, header, nonce)             | 21/22 first run; the one failure (`/i/<uuid>`, a 30 s timeout) passed alone twice | 22/22  |
| `apps/business/e2e/csp.spec.ts` (every dashboard and account screen, signed in) | 8/8                                                                               | 8/8    |
| `apps/admin/e2e/csp.spec.ts` (every console screen, signed in)                  | 6/6                                                                               | 6/6    |

**A WebKit report that is the harness, not the app.** During the WebKit runs `/api/csp-report` logged one
`style-src-elem` inline violation per page while the spec's own `securitypolicyviolation` collector saw none.
Bisected: one `page.screenshot()` in WebKit produces exactly one report (Playwright hides the caret with an
injected `<style>`), Chromium none, and no load without a screenshot produces any; the runner's
`screenshot: 'only-on-failure'` takes one per test. Real visitors take no Playwright screenshots.

**q161 (Next's 404 inline style in WebKit) — resolved: it no longer occurs.** The 404s of all three apps report no violation on either engine under the enforced policy (web's `/this-route-does-not-exist`; business's section and listing 404s, 4/4; admin's `/system/not-a-section`, 2/2). The business and admin 404 tests did not collect violations before; they do now, so a return fails the suite.

## 4. OWASP ASVS 4.0.3 Level 2 — delta since Phase 1

Re-executed against HEAD (2026-10-14) as a delta over `phase1-review.md`: every Phase 1 PASS re-checked
against the code added since, every open item re-checked. Each line below was verified at the cited file.

**Holds:** Argon2id (`identity.constants.ts`), refresh rotation and family revocation on reuse
(`session.service.ts`), access-token TTL ≤ 60 min, deny-by-default `JwtAuthGuard`, the admin/public/requires
route sweeps (`admin-routes`, `public-routes`, `requires-sweep`, `route-shadowing` e2e tests), object-level
checks answering 404 (sampled in commerce, monetization, ads, restaurant, social), the global
`ValidationPipe({ whitelist, forbidNonWhitelisted, transform })`, parameterised SQL (every `${}` inside a
`.query(` outside migrations is a constant, a placeholder index or a closed union), prepared CQL, PII
encryption (`PiiCipher`, AES-256-GCM), log redaction, Helmet/HSTS/CORS allow-list, Postgres TLS, magic-byte
upload checks and `limitInputPixels`, signed and idempotent Stripe webhooks, signature checks on every other
webhook, Swagger off in production.

**Fixed in TASK-109(a2)** (2026-10-14). Each has a test that fails on the old code — for A1–A5 and A7
shown by restoring the old line and watching it fail; A6's asserts the new value, which the old one is not:

| #   | ASVS             | Finding (verified)                                                                                          | Fix and evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --- | ---------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| A1  | 2.1.7            | No breached-password check (PRD §12 q180, open since Phase 1).                                              | **Decided (owner):** HIBP k-anonymity, fail open. `PwnedPasswordsChecker` sends the SHA-1's first five hex characters (`Add-Padding`) and matches the suffix locally; `PasswordHasher.assertPolicy` refuses only a definite hit (400 `breached_password`), after the length rule, at registration, phone registration and password change/reset. Off unless `PWNED_PASSWORDS_URL` is set — never in local runs, CI or tests; the chart sets it for api-core. `breached-passwords.test.ts`. |
| A2  | 2.2.1 / 13.x     | The throttler's storage was in-memory; prod api-core scales to 12 pods, so `auth` was ~240/min per address. | `RedisThrottlerStorage`: one Lua script per call (fixed-window counter + block key) on the `cache` role; a Redis failure falls back per call to the package's in-memory storage (the old per-pod limit). `redis-throttler.integration.test.ts`: two Nest apps on one Redis, the 4th request on either is 429 (200 with the storage removed). After a failure it stays off Redis for 5 s (TASK-109a3), so an outage does not add ioredis's retry delay to each throttled request.           |
| A3  | 13.x (CLAUDE.md) | `GameThrottle` decorated nothing; `/games` took the default 300/min.                                        | `@GameThrottle()` on `GamesController`; `throttle-buckets.test.ts` reads its metadata.                                                                                                                                                                                                                                                                                                                                                                                                     |
| A4  | 12.1.1           | Voice search's `FileInterceptor('audio')` had multer's defaults: memory, no size limit.                     | `VOICE_UPLOAD_OPTIONS`: one file, at most `SEARCH_VOICE_MAX_BYTES_CEILING` (the ceiling `search.voice.maxBytes` cannot exceed). `voice-upload-limits.test.ts`: the route's own interceptor carries it; a probe app answers 413 one byte over.                                                                                                                                                                                                                                              |
| A5  | 8.1.1            | No `Cache-Control: no-store` on authenticated API responses (five routes set it).                           | `authenticatedNoStore` middleware before the guards: every response to a request carrying a credential header is `no-store, private`, a 401 included. `bootstrap.e2e.test.ts`, `no-store.test.ts`.                                                                                                                                                                                                                                                                                         |
| A6  | 2.1.1            | `PASSWORD_MIN_LENGTH_FLOOR = 8`: the minimum could be configured below 12.                                  | Floor 12 for setting a password; sign-in keeps NIST's 8 (`LOGIN_PASSWORD_MIN_LENGTH`) so no existing password is locked out. `identity.test.ts`, `crypto.test.ts`.                                                                                                                                                                                                                                                                                                                         |
| A7  | 7.1.1            | `x-captcha-token` was logged in clear.                                                                      | Redacted; the sweep in `redaction.test.ts` now covers every `x-*` credential header, not only `x-jeiger-*`. **Not a gap, on inspection:** the transcoder's poster read — sharp's default `limitInputPixels` (268,402,689) applies, on ffmpeg's own output.                                                                                                                                                                                                                                 |

**Accepted exception — Decided (owner, 2026-10-14), PRD §12 q1218:** Redis and Cassandra connections are not
TLS (Phase 1 marked 9.2.x PASS on Postgres alone). Both are in-cluster only, password-authenticated and
reachable only through NetworkPolicies from the api/worker/game pods; neither is internet-exposed. Store TLS is
tracked with TASK-109(b)'s infrastructure work.

**Not re-verified here:** SSRF (5.2.6) and an external penetration test — neither was in this slice.

## 5. OWASP MASVS v2 — `apps/mobile`

Executed against the app's source and Expo config (`apps/mobile/android/` is a git-ignored local prebuild and
was read only as supporting evidence; there is no `ios/`).

**Holds:** tokens in `expo-secure-store` with `WHEN_UNLOCKED_THIS_DEVICE_ONLY`, AsyncStorage/`localStorage`
refused by lint (`apps/mobile/.oxlintrc.json`); server-side logout; cleartext refused in staging/prod
(`with-tls-pinning.js`); at least two pins required; the Jitsi WebView restricted to its room origin with no
extra windows; App Links `autoVerify`; R8 and resource shrinking in release; Hermes; no tracking SDKs;
export and erasure in settings.

**Fixed in TASK-109(a2)** (2026-10-14), each with a test that fails on the old code by construction (it
asserts what the old code lacked; none was run against the old code):

| #   | MASVS             | Finding                                                                                                                                                         | Fix and evidence                                                                                                                                                                                                                                                                                                                                                                                       |
| --- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| M1  | AUTH-2 / `AUTH-4` | **The biometric lock was never enforced**: only the settings screen read it.                                                                                    | `BiometricLock` wraps the navigator in `app/_layout.tsx`: covered on a cold start until `authenticate()` passes, covered on background (the app-switcher snapshot too) and asked on return; a failed prompt leaves Unlock; off by default. `biometric-lock.test.tsx` (behaviour, and the layout wraps the `Stack`).                                                                                    |
| M2  | NETWORK-2         | iOS pins were emitted under `NSPinnedCAIdentities` (a CA or sub-CA only) while the recipe hashes the **leaf** key — every pinned iOS request would have failed. | `NSPinnedLeafIdentities` (Apple: with both keys "ATS requires a match in each category"); the backup must be the **next leaf key**, not the issuing CA — README and plugin header corrected. `tls-pinning.test.ts`. A device run is TASK-110's. The ingress keys no longer rotate at renewal (`private-key-rotation-policy: Never`, TASK-109a3); the next-key procedure is in `apps/mobile/README.md`. |
| M3  | STORAGE-2         | Android `allowBackup` defaulted on.                                                                                                                             | `android.allowBackup: false` (a field of the installed `@expo/config-types`, written by Expo's `AllowBackup` plugin). `app-config.test.ts`.                                                                                                                                                                                                                                                            |
| M4  | PLATFORM-1        | OS-opened links reached Expo Router without `pathFromDeepLink`'s check.                                                                                         | `app/+native-intent.tsx` (`redirectSystemPath`): ours and valid → its path; anything else → home. `native-intent.test.ts`.                                                                                                                                                                                                                                                                             |

**For TASK-110 (store release), recorded not fixed:** screenshot/app-switcher masking on chat, dating and
wallet screens (STORAGE-2/PLATFORM-3); an iOS privacy manifest (PRIVACY-3, already in TASK-110's scope);
root/jailbreak and attestation (RESILIENCE-1/4 — Play Integrity / App Attest, server-verified); an https-only
refinement of the mobile env schema for non-development profiles (NETWORK-1).

## 6. Found on the way, outside this slice

- **Private media cannot load in a browser in staging or prod yet.** `StorageService.signedGetUrl` signs
  against `S3_ENDPOINT`, which both snapshots set to the in-cluster
  `http://minio.<env>-data.svc.cluster.local:9000`. This is PRD §12 q197/q435 (no CDN provisioned); the
  enforced CSP neither causes nor fixes it.
- **Local MinIO** (`jeiger-local-minio`) is still crash-looping on "file access denied" on its data volume
  (recorded at TASK-108m: the root-owned-volume case in `docs/LOCAL_SETUP.md`, a one-time chown). Not touched.
