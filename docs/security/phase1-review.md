# Phase 1 security review — OWASP ASVS 4.0 Level 2

**P35 · TASK-035 · PRD §8 (Security, Privacy & compliance) · PDD §15 · CLAUDE.md (Security & infrastructure)**
**Reviewed:** 2026-09-12 · **Scope:** `apps/api`, `apps/web`, `apps/business`, `apps/admin`, `apps/mobile`, `infra/`
**Reviewer:** the sole developer, reviewing their own work (CLAUDE.md, Workflow) — read the
_Limits of this review_ section at the end before relying on it.

This is the security half of the Phase 1 quality gate. It walks the six ASVS chapters the task
names — authentication, session management, access control, input validation, file upload and
logging — states what the codebase does for each requirement, and records the **eleven findings**
the walk produced. Nine were fixed in this task; two are recorded as accepted risk with the
conditions under which they stop being acceptable.

Every "✅" below names the file that implements the control and, where one exists, the test that
would fail if it stopped working. A requirement with no test is marked "✅ (untested)" rather than
quietly grouped with the rest — the difference is the whole point of writing this down.

---

## Findings

| #   | ASVS           | Severity | What                                                                                       | Status                         |
| --- | -------------- | -------- | ------------------------------------------------------------------------------------------ | ------------------------------ |
| 1   | 14.2.1         | High     | Three reachable `multer` DoS advisories on the only multipart endpoint in the service      | **Fixed** — `pnpm.overrides`   |
| 2   | 4.1.1, 4.1.3   | High     | 121 mutating routes gated by nothing that a test could see; no sweep asserted the rule     | **Fixed** — `requires-sweep`   |
| 3   | 1.14.6, 14.2.1 | Medium   | Coverage floor had stopped measuring seven implemented modules, so it proved little        | **Fixed** — exclusions + test  |
| 4   | 13.1.1, 13.2.1 | Medium   | 105 authenticated operations documented no 401; 145 body routes documented no 400          | **Fixed** — global responses   |
| 5   | 13.1.1         | Medium   | Nine authenticated routes published no bearer requirement; one public route claimed one    | **Fixed** — annotations + test |
| 6   | 13.1.1         | Low      | Every documented error response had no body schema, so clients typed errors as `unknown`   | **Fixed** — `ErrorResponseDto` |
| 7   | 5.1.1, 1.5.2   | Low      | Six operations documented no success response at all                                       | **Fixed** — decorators         |
| 8   | 14.1.1         | Low      | `no-explicit-any` and `ban-ts-comment` were a rule in CLAUDE.md and not in the linter      | **Fixed** — `oxlint/base.json` |
| 9   | 1.4.4, 4.1.5   | Low      | No test asserted that the error envelope a client branches on is the one the filter writes | **Fixed** — contract test      |
| 10  | 2.1.7          | Medium   | Passwords are not checked against a breached-credential corpus                             | **Accepted** — PRD §12 Q180    |
| 11  | 3.3.1, 1.4.4   | Low      | Session revocation fails **open** on an unreachable Redis, bounded by the access-token TTL | **Accepted** — design, ADR-009 |

Findings 4–7 and 9 are all the same underlying problem, and it is worth naming: **the published
contract was not a gate**. Three web apps, a React Native app and, at `api.access`, third-party
integrators read that schema, and nothing in the repository noticed when it changed or was wrong.
`test/contract/openapi-contract.e2e.test.ts` and its committed digest are the fix.

---

## V2 Authentication

| #      | Requirement                                       | Status                                                                                                                                                                                                                         |
| ------ | ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2.1.1  | Minimum 12-character passwords permitted          | ✅ `security.password_min_length` (`config-keys.ts`), enforced in `password.service.ts`. A `config` row, not a constant, because PRD §8 makes it region-tunable.                                                               |
| 2.1.2  | At least 64 characters permitted, no truncation   | ✅ Argon2id hashes the whole input; no length cap on the way in.                                                                                                                                                               |
| 2.1.3  | No composition rules                              | ✅ Length only. No class requirements anywhere.                                                                                                                                                                                |
| 2.1.7  | Checked against a breached-password set           | ❌ **Finding 10.** Nothing checks a corpus. See _Accepted risk_ below.                                                                                                                                                         |
| 2.1.9  | No periodic rotation requirement                  | ✅ No rotation key exists.                                                                                                                                                                                                     |
| 2.2.1  | Anti-automation on credential endpoints           | ✅ `THROTTLE_BUCKETS.auth` (20/min) and `.otp` (5 per 5 min), applied by `@AuthThrottle()` / `@OtpThrottle()` at the class so a later route cannot forget; plus `@RequiresCaptcha()` driven by `security.captcha_required_on`. |
| 2.2.2  | CAPTCHA is not the only defence                   | ✅ Throttle is independent of CAPTCHA, and the CAPTCHA **fails closed** (`captcha.guard.ts`).                                                                                                                                  |
| 2.2.3  | The account owner is notified of security changes | ✅ `identity-notifications.service.ts` triggers on password reset, email change and new-device sign-in.                                                                                                                        |
| 2.4.1  | Passwords stored with an approved KDF             | ✅ Argon2id, `ARGON2_PARAMETERS` = 19 MiB / t=2 / p=1 — the OWASP recommendation — as **constants**, because a hash cost an operator could lower from a console is not a control.                                              |
| 2.5.1  | No default or shared credentials                  | ✅ `pnpm --filter api keys:dev` generates per-checkout keys; nothing is committed.                                                                                                                                             |
| 2.5.2  | No password hints                                 | ✅ No such field.                                                                                                                                                                                                              |
| 2.5.4  | No shared knowledge-based recovery                | ✅ Recovery is an emailed token or a recovery code; no questions.                                                                                                                                                              |
| 2.5.6  | Reset tokens are single-use, short-lived, random  | ✅ `security.password_reset_ttl_minutes`; tokens hashed at rest, consumed on use.                                                                                                                                              |
| 2.5.7  | Reset invalidates every session                   | ✅ `password.service.ts:95` calls `sessions.revokeAll(userId, 'password_reset')`, and the same for an email change and a status change.                                                                                        |
| 2.6.x  | Look-up secrets (recovery codes) single-use       | ✅ `POST /me/mfa/recovery-codes`; a used code is consumed.                                                                                                                                                                     |
| 2.7.x  | Out-of-band (OTP) authenticators                  | ✅ Five distinct OTP limits — wrong guesses, copies, gap, per-phone/hour, per-IP/hour — the last two failing **closed**. The code lives in Redis as a keyed hash under a key named only by challenge id or blind index.        |
| 2.8.1  | TOTP secrets are 128-bit+ and single-use per step | ✅ `user_totp.last_used_counter` refuses a replayed code. The secret is the one credential that is **encrypted** rather than hashed, because the server recomputes from it.                                                    |
| 2.9.x  | Cryptographic (passkey) authenticators            | ✅ `@simplewebauthn/server`; a **non-zero** signature counter that fails to advance is refused as a clone (`passkey.service.ts`).                                                                                              |
| 2.10.1 | Service accounts hold no interactive password     | ✅ No service account exists in `users`.                                                                                                                                                                                       |

Two things worth stating beyond the table. **`POST /auth/login` answers a challenge or tokens, never
both** (`AuthSessionResponse` \| `MfaChallengeResponse`), so a second factor is not a screen a client
can skip. And the platform **refuses to remove an account's last credential**, which is where
`AUTH-4`'s biometric-fallback semantics live.

## V3 Session management

| #     | Requirement                                        | Status                                                                                                                                                                                                    |
| ----- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 3.2.1 | A new session token is generated on authentication | ✅ Every login creates a `user_sessions` row and a fresh refresh-token family.                                                                                                                            |
| 3.2.3 | Tokens stored securely on the client               | ✅ Web: `HttpOnly; Secure; SameSite=Lax` cookies set only by the BFF (`apps/web/src/lib/server/session.ts`). Mobile: `expo-secure-store` only — a lint rule forbids `AsyncStorage` under any import path. |
| 3.3.1 | Logout invalidates the session                     | ✅ `revokeFamily`, plus a Redis revocation marker the guard checks per request. See **Finding 11** for the failure mode.                                                                                  |
| 3.3.2 | Re-authentication or timeout                       | ✅ `security.access_token_ttl_minutes` (capped at an hour) and `security.refresh_token_ttl_days`.                                                                                                         |
| 3.3.3 | Administrative termination of sessions             | ✅ `POST /admin/users/:id/status` revokes all; `DELETE /auth/sessions/:id` and `POST /auth/sessions/revoke-all` for the account itself.                                                                   |
| 3.3.4 | Active sessions are listed to the owner            | ✅ `GET /auth/sessions`, with device binding.                                                                                                                                                             |
| 3.4.1 | `Secure` on session cookies                        | ✅ `httpOnlyFlags({ secure })`, with `secure` true outside local development.                                                                                                                             |
| 3.4.2 | `HttpOnly`                                         | ✅ Same helper; the name is the rule.                                                                                                                                                                     |
| 3.4.3 | `SameSite`                                         | ✅ `Lax`, plus an explicit `Origin` check on every cookie-authenticated mutation (`assertSameOrigin`).                                                                                                    |
| 3.4.5 | Path scoped                                        | ✅ The refresh cookie is scoped to `REFRESH_COOKIE_PATH`, so it is not sent on every request.                                                                                                             |
| 3.5.2 | Static API secrets are not used                    | ✅ No static API key exists. Tokens only.                                                                                                                                                                 |
| 3.5.3 | Stateless tokens are verified with a strong sig    | ✅ Ed25519 JWTs whose `kid` is **derived from the key**, so rotation is a volume remount rather than a deploy.                                                                                            |
| 3.7.1 | Session exists before sensitive operations         | ✅ Global `JwtAuthGuard`, opt-out only with `@Public()`.                                                                                                                                                  |

**Refresh-token reuse is treated as compromise.** A token presented twice revokes the whole family,
because there is no way to tell the legitimate client from whoever else holds a copy — and the
revocation commits _outside_ the transaction that rejects the request, so a rollback cannot undo it.

## V4 Access control

| #     | Requirement                                              | Status                                                                                                                                                                                                       |
| ----- | -------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 4.1.1 | Access controls enforced on a trusted service layer      | ✅ Guards on the API. No client decision is trusted; `apps/web` calls the same `can()` SDK only to choose between an upgrade prompt and a hidden control.                                                    |
| 4.1.2 | Attributes used for access control are not user-editable | ✅ `Principal.roles` is read per request and **fails closed**, never stamped into a token. The geo country comes from edge headers, never a parameter.                                                       |
| 4.1.3 | Least privilege, and a test that says so                 | ✅ **Finding 2's fix.** `test/requires-sweep.e2e.test.ts` walks every route Nest instantiated: a mutating route carries `@Requires`, or `@RequiresPermission`, or a waiver whose reason it matches.          |
| 4.1.5 | Fail securely                                            | ✅ Flags resolve **off** on any failure; the mode and geo registries **deny** when a hook cannot answer; the CAPTCHA and the two per-hour OTP ceilings fail **closed**. The one exception is **Finding 11**. |
| 4.2.1 | No insecure direct object references                     | ✅ Someone else's draft, collection, review or case is a **404, not a 403** — a 403 would confirm the row exists. Asserted in the controller tests added by this task.                                       |
| 4.2.2 | Anti-CSRF on state-changing operations                   | ✅ The API is token-authenticated and sets no cookie of its own; the BFF adds a CSRF token plus the `Origin` check for cookie-authenticated mutations.                                                       |
| 4.3.1 | Administrative interfaces use multi-factor               | ✅ `security.mfa_required_for_internal_roles`; `auth.business_2fa` for business accounts.                                                                                                                    |
| 4.3.2 | Directory browsing disabled                              | ✅ Nothing static is served. Swagger exists only outside production, which `test/production-mode.e2e.test.ts` asserts on the response header.                                                                |
| 4.3.3 | Additional authorisation for high-risk changes           | ✅ Impersonation needs a reason of at least 10 characters (400 without one), refuses an internal-role holder, and cannot reach a gated route.                                                                |

Two sweeps carry this chapter, and both walk the **shipped** router rather than a list:
`admin-routes.e2e.test.ts` (the Read-only Auditor's derived grant cannot reach a mutating route) and
`requires-sweep.e2e.test.ts` (every mutation is gated). A route added later fails one of them until
somebody decides what gates it.

## V5 Validation, sanitisation and encoding

| #     | Requirement                              | Status                                                                                                                                                                                                                                                                                                                          |
| ----- | ---------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5.1.1 | No mass assignment / parameter binding   | ✅ `ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })`, globally. An unknown field is a 400 with `fieldErrors`, which `bootstrap.e2e.test.ts` asserts over HTTP.                                                                                                                                 |
| 5.1.3 | All input is validated                   | ✅ `class-validator` DTOs at every boundary, plus `.strict()` zod schemas in `packages/contracts` for the combination rules `class-validator` cannot state (rating windows, slot windows, action pairs).                                                                                                                        |
| 5.1.4 | Structured data is schema-validated      | ✅ Same, and the API's own error envelope is re-parsed through `ErrorEnvelopeSchema` on the way out.                                                                                                                                                                                                                            |
| 5.2.1 | Untrusted HTML is sanitised              | ✅ DOMPurify before any `dangerouslySetInnerHTML`; everything else renders through React's escaping.                                                                                                                                                                                                                            |
| 5.2.5 | No template injection                    | ✅ Notification copy is Handlebars with no `{{{triple}}}` in any seeded template, rendered at dispatch.                                                                                                                                                                                                                         |
| 5.2.6 | SSRF protections                         | ✅ (untested) Nothing fetches a user-supplied URL. A product's `url` is **answered, not followed** — the `visit` action returns the moderated URL rather than redirecting, so this is never an open redirector. Spotify and OIDC endpoints come from `config`, editable only by an administrator with `permission.config.edit`. |
| 5.3.4 | Parameterised queries                    | ✅ TypeORM parameters throughout, and Cassandra **prepared statements only** — the driver client is not reachable from domain code.                                                                                                                                                                                             |
| 5.3.8 | No local file inclusion / path traversal | ✅ Object keys are derived from ids and a **sniffed** extension (`storage-keys.ts`), never from a supplied filename, and run through `assertValidObjectKey`.                                                                                                                                                                    |
| 5.5.2 | Safe deserialisation                     | ✅ JSON only, 256 kB limit. No `eval`, no `Function`, no YAML.                                                                                                                                                                                                                                                                  |

## V12 Files and resources

| #      | Requirement                             | Status                                                                                                                                                          |
| ------ | --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 12.1.1 | Upload size limits                      | ✅ `upload.max_image_bytes`, `upload.max_image_pixels`, and a 256 kB JSON cap on every non-multipart body.                                                      |
| 12.1.2 | Decompression / pixel bombs refused     | ✅ `sharp` with `limitInputPixels` plus a dimension cap. A crafted image is rejected, not resized.                                                              |
| 12.2.1 | Type validated against expected content | ✅ **Magic bytes**, via `file-type`, never the extension or the `Content-Type` header. A `.png` containing PHP is refused; asserted in `upload-safety.test.ts`. |
| 12.3.1 | Filenames do not reach the filesystem   | ✅ See 5.3.8.                                                                                                                                                   |
| 12.3.3 | No path traversal in the stored key     | ✅ Same.                                                                                                                                                        |
| 12.4.1 | Files stored outside the web root       | ✅ Private S3-compatible buckets; the public bucket is asserted non-public at boot (`bucket-visibility.ts`).                                                    |
| 12.4.2 | Uploads scanned                         | ✅ The moderation pipeline (Private Detector / Review-Before-Send) runs **before** content persists or sends. Not an anti-virus; noted in _Limits_.             |
| 12.5.1 | Uploads are not executed                | ✅ Served from object storage through signed URLs; re-encoded to WebP/AVIF, so the bytes served are not the bytes uploaded. EXIF, including GPS, is stripped.   |
| 12.6.1 | No open redirect from a supplied URL    | ✅ See 5.2.6.                                                                                                                                                   |

## V7 Error handling and logging

| #     | Requirement                                   | Status                                                                                                                                                                                                  |
| ----- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 7.1.1 | No credentials or PII in logs                 | ✅ pino `redact.paths` = `REDACT_PATHS`, applied at serialisation so a redacted value never reaches a transport. Headers are enumerated explicitly rather than redacting `req.headers` wholesale.       |
| 7.1.2 | No sensitive data in stack traces to clients  | ✅ `AllExceptionsFilter` answers one envelope; `details` is **4xx only**, because the specifics of a fault of ours are reconnaissance. A health 503 is redacted to indicator statuses with no messages. |
| 7.1.3 | Security events are logged                    | ✅ `admin_audit` for every admin mutation, `user_audit_trail` (Cassandra) for `AUTH-8`'s activity trail, `notification_log` for every refusal to send.                                                  |
| 7.2.1 | Authentication decisions are logged           | ✅ Logged, and deliberately **without the address**: the account id and the outcome.                                                                                                                    |
| 7.2.2 | Access-control failures are logged            | ✅ The `can()` refusal carries its reason into the response and the log line.                                                                                                                           |
| 7.3.1 | Logs are protected from injection             | ✅ JSON only; pino serialises rather than concatenates, so a newline in a field cannot forge a line.                                                                                                    |
| 7.3.3 | Security logs are protected from modification | ✅ `admin_audit` is append-only, enforced by **database triggers** on UPDATE, DELETE and TRUNCATE — not by application convention. `migrations.integration.test.ts` proves it.                          |
| 7.4.1 | A generic message on an unexpected failure    | ✅ One envelope, one `code`, one sentence.                                                                                                                                                              |

`privacy.location_history_lawful_basis` is region-scoped, **fails closed**, and its decision is
written on every location row. An IP address is never stored, in any form.

## Transport, configuration and infrastructure (V1, V9, V14)

| #      | Requirement                          | Status                                                                                                                                        |
| ------ | ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- |
| 9.1.1  | TLS for all client traffic           | ✅ HSTS via helmet; ingress terminates TLS (P36). Mobile pins SPKI in production builds.                                                      |
| 9.2.1  | TLS to backend stores                | ✅ Postgres TLS with a CA path; Cassandra `PasswordAuthenticator`; Redis `requirepass` + `protected-mode yes`. No store is internet-exposed.  |
| 14.1.1 | Build fails on a security warning    | ✅ **Finding 8's fix**: `typescript/no-explicit-any` and `typescript/ban-ts-comment` are now errors. `oxlint --deny-warnings` everywhere.     |
| 14.2.1 | Dependencies are current and audited | ✅ `pnpm audit --audit-level=high` is a hard CI gate. **Finding 1** was found by running it in this task and fixed by an override.            |
| 14.3.2 | No debug features in production      | ✅ Swagger is absent in production, asserted over HTTP.                                                                                       |
| 14.3.3 | No version fingerprinting            | ✅ `x-powered-by` off (helmet); the 404 outside `/api` answers this app's envelope rather than Express's HTML page.                           |
| 14.4.1 | Typed responses                      | ✅ JSON, with `charset` from Express.                                                                                                         |
| 14.4.3 | Content-Security-Policy              | ✅ helmet's default on the API; `'unsafe-inline'` for `script-src` only outside production, and only because swagger-ui needs it.             |
| 14.4.4 | `X-Content-Type-Options: nosniff`    | ✅ helmet.                                                                                                                                    |
| 14.4.5 | HSTS                                 | ✅ helmet.                                                                                                                                    |
| 14.4.7 | Framing restricted                   | ✅ helmet's `frame-ancestors 'self'`.                                                                                                         |
| 14.5.3 | CORS allow-list, never `*`           | ✅ `CORS_ALLOWED_ORIGINS`, an explicit list, with `credentials: true`. Asserted in `bootstrap.e2e.test.ts`.                                   |
| 1.2.2  | Least-privilege service accounts     | ✅ Per-deployable database roles; containers run `USER node`, non-root, read-only FS where possible.                                          |
| 1.14.6 | No unsupported or unverified code    | ✅ **Finding 3's fix**: the coverage floor measures every implemented module again, and a test refuses an exclusion for a folder with source. |

---

## Accepted risk

### Finding 10 — passwords are not checked against a breached corpus (ASVS 2.1.7)

**What.** A person may choose a password that appears in a public breach corpus. Length is the only
check, and `security.password_min_length` is the only knob.

**Why it is not fixed here.** Satisfying 2.1.7 means consulting a corpus, and that is a product
decision this task cannot make for three reasons: it adds a **third-party dependency in the
registration path** (the k-anonymity Have I Been Pwned range API is the usual choice, which means an
outbound call on every password set, and a decision about what to do when it is down); the
alternative, an embedded list, is a **data set with a size and a source** somebody has to choose; and
neither appears anywhere in the PRD, the PDD or the feature map. Inventing it would be inventing a
requirement, which CLAUDE.md forbids.

**Recorded as PRD §12 question 180**, with the two options and their costs stated. Until it is
answered, the compensating controls are the `auth` throttle bucket (20 attempts a minute),
`@RequiresCaptcha('login')`, Argon2id at the OWASP cost, and 2FA — which together make credential
stuffing expensive rather than impossible.

**When this stops being acceptable:** before the Phase 1 production release (P41 ships to staging;
the production gate is P109). A breached password is the single most likely way a real account is
taken over, and the compensating controls slow that down rather than prevent it.

### Finding 11 — session revocation fails open on an unreachable Redis (ASVS 3.3.1)

**What.** Revocation is a Redis marker the global guard checks on every request. When Redis is
unreachable, the guard **admits** the request rather than refusing it, so a revoked access token
keeps working until it expires — at most `security.access_token_ttl_minutes`, which is capped at an
hour.

**Why it is deliberate.** The alternative is that a Redis blip logs out every signed-in user of the
platform, including the operators trying to fix it. The bound is real and small, the refresh path
still fails closed (a revoked family cannot mint a new access token from PostgreSQL), and
"revoke-all" is immediate whenever Redis is up — which is the case this control exists for.

**When this stops being acceptable:** if `security.access_token_ttl_minutes` is ever raised above
its cap, or if Redis stops being a single-region dependency. Both would change the size of the
window, and the trade is only defensible while the window is minutes.

---

## Limits of this review

Said plainly, because a security document that overstates its own coverage is worse than none.

- **It is a self-review.** CLAUDE.md makes the sole developer their own reviewer, and this is that
  arrangement working as designed — not an independent assessment. No third party has looked at this
  code. A penetration test and an external ASVS verification are not scheduled anywhere in the plan,
  and should be, before the production release.
- **It is a code review, not a running-system test.** Every "✅" is a reading of the source plus,
  where named, a test. Nothing here was established by attacking a deployed instance. The k6 load
  run and the Playwright suites exercise behaviour; neither is an attack.
- **ASVS chapters not walked:** V6 (stored cryptography) beyond the PII columns and signing keys,
  V8 (data protection) beyond erasure and export, V10 (malicious code), V11 (business logic) beyond
  the state machines the unit suite covers, V13 (API) beyond the contract snapshot. They are not
  claimed either way.
- **Moderation is not anti-virus.** 12.4.2 is satisfied by a content-moderation pipeline, which
  judges what an image depicts. Nothing scans an upload for malware. The re-encode is what makes that
  defensible — a payload in the original bytes does not survive `sharp` — and it is why the original
  is never served.
- **Three advisories remain at moderate**, all in `apps/mobile`'s development dependencies
  (`xcode>uuid`, `query-string>decode-uri-component`, `detox>stream-json`) plus one in
  `cassandra-driver>adm-zip` with no published patch. CLAUDE.md gates on high and critical;
  `docs/security/dependency-exceptions.md` carries the reasoning for each.
- **The mobile app's transport pinning is unverified on a device.** The config is asserted by
  `expo config --type introspect`; no signed build has been run against a proxy. PRD §12 question 166.
