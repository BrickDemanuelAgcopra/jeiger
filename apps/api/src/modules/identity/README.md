# `identity` module

**PRD areas:** `AUTH-*` · **Implemented by:** P10 · TASK-010 (email path) · **Source of truth:** PDD §5.2, §15 · **Decisions:** [ADR-017](../../../../../docs/adr/ADR-017-identity-and-sessions.md)

Accounts, credentials, sessions and devices. P10 ships the email half of `AUTH-1`
and all of `AUTH-3`; P11 adds phone/OTP and social OIDC, P12 adds 2FA, passkeys,
deletion and the GDPR export, P13 adds roles and impersonation.

## The exported surface is one method

```ts
IdentityService.authenticate(bearerToken): Promise<Principal>
```

That is what the global `JwtAuthGuard` calls, and it is the whole of what leaves
this folder. Every other module learns who is asking from `request.user`:

```ts
@Get('mine')
list(@CurrentUser() principal: Principal) { … }
@Post('one')
act(@CurrentUser('id') userId: string) { … }
```

Nothing outside this folder reads `users`, `user_credentials`, `user_sessions`,
`refresh_tokens`, `user_devices` or `user_tokens` (CLAUDE.md, Backend).

## Three things worth knowing before changing anything here

**Email and phone are a column pair.** An AES-256-GCM `*_encrypted bytea` that
nobody can read, plus a keyed `*_index` blind index that is the only way to look
an account up. Both go through `UserStore`; `PiiCipher` and `BlindIndex` are
injected there and nowhere else in the business logic, because a call site that
does two of the three steps by hand will eventually do them differently and
produce a row nobody can find. All four keys are HKDF subkeys of one mounted
file — run `pnpm --filter api keys:dev` once in a fresh checkout.

**A session is a refresh-token family, and reuse revokes all of it.** Rotation is
a conditional `UPDATE … WHERE used_at IS NULL`; a spent token presented again
means two parties hold copies and there is no way to tell them apart, so the
whole family dies. That revocation must **commit outside** the transaction that
rejects the request — throwing out of a `transaction()` callback rolls it back,
which silently undoes exactly the thing detection exists to do.

**Failure modes are chosen, not incidental.** The Redis revocation marker fails
_open_ (a store outage must not become an authentication outage; the exposure is
bounded by the access-token TTL). A notification failure never fails the thing it
announces. An unknown address and a wrong password produce the same error _and_
comparable time. The two acknowledgement routes answer 202 for every input.

## Layout

```
identity.service.ts          the exported port — verify a token, answer a Principal
identity.types.ts            Principal, RequestContext, the domain errors
identity.constants.ts        HKDF labels, envelope layout, Argon2 parameters, link paths
crypto/                      key-material · pii-cipher · blind-index · request-fingerprint · password-hasher
tokens/                      access-token (Ed25519 JWT) · opaque-token · single-use-token
session/                     session.service (families, rotation, devices) · revocation-cache
user-store.service.ts        the only code that encrypts, decrypts or indexes an address
registration · authentication · password · email-verification    the four flows
identity-notifications.service.ts   the four Account templates, best-effort
auth.controller.ts           /auth/*  — every route @Public() + @AuthThrottle()
sessions.controller.ts       /auth/sessions* — the device list and revocation
```

## Deliberately absent

`@Requires()` (P14 owns the `can()` decorator; `FEATURE_KEYS` has no entry for
signing in), roles on the principal (P13), any `DOMAIN_EVENT_NAMES` entry (nothing
consumes one yet; P11 opens the `user.*` namespace), and a JWKS endpoint (nothing
verifies out-of-process until `apps/game` in P59).
