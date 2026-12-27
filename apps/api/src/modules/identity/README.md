# `identity` module

**PRD areas:** `AUTH-*` · **Implemented by:** P10 · TASK-010 (email path), P11 · TASK-011 (phone, OTP, social, CAPTCHA), P12 · TASK-012 (2FA, passkeys, deletion, erasure, export, activity trail), P13 · TASK-013 (the support console and impersonation) · **Source of truth:** PDD §5.2, §15 · **Decisions:** [ADR-017](../../../../../docs/adr/ADR-017-identity-and-sessions.md), [ADR-018](../../../../../docs/adr/ADR-018-phone-oidc-and-modes.md), [ADR-019](../../../../../docs/adr/ADR-019-account-security-and-data-rights.md), [ADR-020](../../../../../docs/adr/ADR-020-rbac-and-impersonation.md)

Accounts, credentials, sessions, devices, one-time codes, social identities,
second factors, and what happens when somebody asks for or deletes their data.
P10 shipped the email half of `AUTH-1` and all of `AUTH-3`; P11 added the phone
half, `AUTH-2` in full, social login and `AUTH-4`'s CAPTCHA; P12 added `AUTH-4`'s
2FA and passkeys, all of `AUTH-6` and all of `AUTH-8`; P13 added `AUTH-7`'s
support console and impersonation, and filled `Principal.roles` in.

`AUTH-7`'s console lives here rather than in `modules/config` because it reads
and writes `users`, and the boundary rule forbids a module touching another
module's tables. The RBAC engine that decides _who may call it_ is `config`'s;
the two meet at `@RequiresPermission()` on the controller and at `RbacService`'s
exported port, never at a join.

## The exported surface is two services…

```ts
IdentityService.authenticate(bearerToken): Promise<Principal>
CaptchaService.assertSatisfied(action, token, ip): Promise<void>
```

The first is what the global `JwtAuthGuard` calls; the second is what the global
`CaptchaGuard` behind `@RequiresCaptcha()` calls, and it is exported only because
that guard is registered in the composition root. It reaches no account data — a
config lookup and an HTTP POST to a vendor. Nothing else leaves this folder.
Every other module learns who is asking from `request.user`:

```ts
@Get('mine')
list(@CurrentUser() principal: Principal) { … }
@Post('one')
act(@CurrentUser('id') userId: string) { … }
```

Nothing outside this folder reads `users`, `user_credentials`, `user_sessions`,
`refresh_tokens`, `user_devices`, `user_tokens` or `user_identities`
(CLAUDE.md, Backend). `Principal.phoneVerified` exists for exactly that reason:
the `profile` module gates Date Mode on it and must not read `users`.

### …plus four closed ports, each added by the prompt that needed it

| Port               | Added | Answers                                                                                                              |
| ------------------ | ----- | -------------------------------------------------------------------------------------------------------------------- |
| `CONTACT_VAULT`    | P43   | seal and open one named PII column, closed over its `ContactField` list                                              |
| `CREDENTIAL_VAULT` | P49   | the same, for a third-party OAuth credential, one AAD per column                                                     |
| `ROOM_TOKENS`      | P58   | a short-TTL room JWT `apps/game` can verify and not mint                                                             |
| `ACCOUNT_SIGNALS`  | P85b  | the device and account **numbers** `TS-3`'s Deception Detector counts — never a row, and **never an IP in any form** |

Each is closed over what it may answer, for one reason: a port that handed back
the rows would be the join CLAUDE.md forbids, wearing an interface. The newest
is the sharpest case — `ACCOUNT_SIGNALS` answers "how many of this account's
devices are also somebody else's", which is a signal, where the list would be a
way to enumerate a stranger's devices from another module.

## Nine things worth knowing before changing anything here

**Email and phone are a column pair, and an account has at least one.** An
AES-256-GCM `*_encrypted bytea` that nobody can read, plus a keyed `*_index`
blind index that is the only way to look an account up. Both go through
`UserStore`; `PiiCipher` and `BlindIndex` are injected there and nowhere else in
the business logic, because a call site that does two of the three steps by hand
will eventually do them differently and produce a row nobody can find. Both
pairs are nullable as of P11 — `AUTH-1` is "register via email **or** phone" —
under `users_identifier_check`, which is what makes "never neither" a database
rule. All five keys are HKDF subkeys of one mounted file: run
`pnpm --filter api keys:dev` once in a fresh checkout.

**A one-time code is five limits, not one.** Wrong guesses, copies of a
challenge and the gap between them are _per challenge_, and all three reset when
a caller starts over — which is why PDD §15's per-phone and per-IP hourly
ceilings exist on top of them, and why those two fail **closed**. The code is
stored as a keyed hash and the number as a ciphertext, so a Redis snapshot
yields nothing, and no key is ever named after a phone number.

**A social identity is the provider's `sub`, never the address.** Apple's relay
address can be switched off and Google's can be changed, so matching on the
address would silently unlink an account the day its owner edited it. The rules
that decide when an assertion may join or create an account are in
`oauth/oauth.service.ts`, and one of them is an account-takeover boundary: an
**unverified** provider address may not adopt an existing account.

**A session is a refresh-token family, and reuse revokes all of it.** Rotation is
a conditional `UPDATE … WHERE used_at IS NULL`; a spent token presented again
means two parties hold copies and there is no way to tell them apart, so the
whole family dies. That revocation must **commit outside** the transaction that
rejects the request — throwing out of a `transaction()` callback rolls it back,
which silently undoes exactly the thing detection exists to do.

**Failure modes are chosen, not incidental**, and they do not all point the same
way. The Redis revocation marker fails _open_: a store outage must not become an
authentication outage, and the exposure is bounded by the access-token TTL. The
OTP throttle and the CAPTCHA fail _closed_: a failed check there costs real money
to an attacker's benefit, or lets every bot through for as long as the outage
lasts. A notification failure never fails the thing it announces. An unknown
address and a wrong password produce the same error _and_ comparable time. The
two acknowledgement routes answer 202 for every input.

**A pending second factor is not a session** (`AUTH-4`). `POST /auth/login`
answers either the token pair or an `MfaChallengeResponse`, never both: when a
factor is required there is no access token, no refresh token and no
`user_sessions` row until it is proved. That is the difference between 2FA and a
screen a client can skip — there is nothing to skip _to_. The TOTP secret is the
one credential here that is **encrypted rather than hashed**, because the server
has to recompute codes from it; a recovery code carries 125 bits, so a plain
`sha256` is enough. A code works exactly once (`last_used_counter`), and a
passkey whose non-zero signature counter fails to advance is refused as a clone.

**The platform will not help somebody make their own account unrecoverable.**
Removing a factor is refused when the policy requires one and it is the last, and
removing a passkey is refused when it is the account's _only_ credential — no
password, no linked provider, no other passkey. That second rule is where
`AUTH-4`'s biometric-fallback semantics live: `user_passkeys.device_type` and
`backed_up` are the authenticator's own BE/BS flags, and a `single_device`
credential is one dropped phone away from an account nobody can get into.

**Erasure and export are a registry, not a list of tables** (`AUTH-6`).
`DataRightsRegistry` in `infra/data-rights` is what lets PDD §15's "across
Postgres, Cassandra, search and object store" happen without this module naming
another module's tables — a contributor registers in its own `onModuleInit`, and
erase and export are one interface so a module cannot implement one and forget
the other. PostgreSQL is deleted **last** and the `admin_audit` receipt is
written **before** it, so a failure leaves an account that is still findable and
a crash leaves evidence the retry completes. The registry is built from whatever
_the process_ instantiated: a module missing from `api-worker.module.ts` is a
module whose rows survive an erasure, silently.

**The OTP reason is the one refusal this module explains.** A refresh token, a
verification link and a social callback all answer without saying why, because
"expired" told apart from "never existed" is a probe for valid values. A
one-time code is different: the caller already proved they asked for the
challenge by holding its id (or, confirming an email, by being signed in; the
signed-out `POST /auth/verify-email/code` gives one answer for all three), and "wrong digits", "expired" and "out of attempts"
call for three different next actions.

## Layout

```
identity.service.ts          the exported port — verify a token, answer a Principal
identity.types.ts            Principal, RequestContext, the domain errors
identity.constants.ts        HKDF labels, envelope layout, Argon2 parameters, link paths
crypto/                      key-material · pii-cipher · blind-index · request-fingerprint · password-hasher
tokens/                      access-token (Ed25519 JWT) · opaque-token · single-use-token
session/                     session.service (families, rotation, devices) · revocation-cache
user-store.service.ts        the only code that encrypts, decrypts or indexes an identifier
otp/                         otp-store (Redis, hashed) · otp-throttle (per phone, per IP) · otp.service
captcha/                     captcha.service (config-selected, fails closed) · siteverify.adapter · @RequiresCaptcha
mfa/                         totp.service (RFC 6238, replay-blocked) · recovery-codes.service
                             passkey.service (@simplewebauthn) · webauthn-relying-party (rpId from config)
                             mfa-challenge.store (Redis: the pending login and the challenge, both single-use)
                             mfa.service (the policy, the step-up, the last-factor rules)
                             mfa.controller (@Public, finishes a login) · me-mfa.controller (manage your own)
account/                     deletion.service (window, restore, immediate erasure) · data-request.service
                             account-export.service (the document) · erasure.service (four stores + receipt)
                             erasure-scheduler (the nightly pattern) · processors/ (the two jobs)
                             me-account.controller · admin-data-requests.controller (@AdminOnly, audited)
activity/                    activity-trail.service (Cassandra) · lawful-basis (fails closed) · me-activity.controller
oauth/                       oidc.types (the port) · openid-client.adapter · oauth-provider.registry
                             oauth-state.store (PKCE + nonce, single-use) · identity-link.store
                             oauth.service (the linking rules) · oauth.controller
registration-availability.service.ts  the country/platform gate, shared by both ways in
registration · phone · authentication · password · email-verification   the five flows
identity-notifications.service.ts   the four Account templates, best-effort
auth.controller.ts           /auth/*  — every route @Public() + @AuthThrottle()
phone.controller.ts          /auth/phone/*, /auth/register/phone — @OtpThrottle()
sessions.controller.ts       /auth/sessions* — the device list and revocation
```

## Deliberately absent

`@Requires()` (P14 owns the `can()` decorator, and `FEATURE_KEYS` has no entry
for signing in or for proving you own a phone), a
"remove my phone number" endpoint (PRD §12 question 23 — removing one has
effects on the mode that requires it, and P12 owns deletion), and a JWKS
endpoint (nothing verifies out-of-process until `apps/game` in P59).

Date Mode is not here either, though its precondition is. `AUTH-5`'s toggle
lives on `profiles.dating_enabled` and therefore in `modules/profile`, because a
table two modules write is what the boundary rule forbids.

And **removing** a phone number: PRD §12 question 23, still open after P12.
Deleting an account and removing one identifier from a live one are different
questions, and the second has to decide what happens to Date Mode.
