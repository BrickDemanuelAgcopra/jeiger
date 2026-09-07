# `identity` module

**PRD areas:** `AUTH-*` · **Implemented by:** P10 · TASK-010 (email path), P11 · TASK-011 (phone, OTP, social, CAPTCHA) · **Source of truth:** PDD §5.2, §15 · **Decisions:** [ADR-017](../../../../../docs/adr/ADR-017-identity-and-sessions.md), [ADR-018](../../../../../docs/adr/ADR-018-phone-oidc-and-modes.md)

Accounts, credentials, sessions, devices, one-time codes and social identities.
P10 shipped the email half of `AUTH-1` and all of `AUTH-3`; P11 adds the phone
half, `AUTH-2` in full, social login and `AUTH-4`'s CAPTCHA; P12 adds 2FA,
passkeys, deletion and the GDPR export; P13 adds roles and impersonation.

## The exported surface is two ports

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

## Six things worth knowing before changing anything here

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

**The OTP reason is the one refusal this module explains.** A refresh token, a
verification link and a social callback all answer without saying why, because
"expired" told apart from "never existed" is a probe for valid values. A
one-time code is different: the caller already proved they asked for the
challenge by holding its id, and "wrong digits", "expired" and "out of attempts"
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
for signing in or for proving you own a phone), roles on the principal (P13), a
"remove my phone number" endpoint (PRD §12 question 23 — removing one has
effects on the mode that requires it, and P12 owns deletion), and a JWKS
endpoint (nothing verifies out-of-process until `apps/game` in P59).

Date Mode is not here either, though its precondition is. `AUTH-5`'s toggle
lives on `profiles.dating_enabled` and therefore in `modules/profile`, because a
table two modules write is what the boundary rule forbids.
