# ADR-017 — Identity: PII at rest, token shapes, and what a session is

**Status:** Accepted · **Date:** 2026-09-07 · **Prompt:** P10 · TASK-010
**Requirements:** PRD `AUTH-1` (email path), `AUTH-3` · **Design:** PDD §5.2 `users`, §15 Security and Privacy · **Feature map:** §1

## Context

P10 implements the first half of `AUTH-*`: registration and login by email, email
verification, password reset, sessions with device binding, and the real
`JwtAuthGuard` that replaces the placeholder shipped in P04.

Three of the documents' instructions are one line each and imply a great deal:

- PDD §15, PII: _"Column-level encryption for phone/email/ID data"_ — which makes
  the column unsearchable, and every login is a search.
- PDD §15, Auth: _"short-lived access tokens, rotating refresh tokens, device
  binding"_ — which says nothing about what happens when a rotated token is
  presented twice.
- PDD §5.2: `users(id, email, phone, status, country, created_at, deleted_at,
restore_until)` — eight columns for an account that also has to record
  verification, an audience, a locale and a display name.

Feature map §1 adds "Enable/disable registration by country & platform" with no
key and no values, and neither document says whether an unverified address may
sign in. This record fixes those.

## Decision

### 1. PII is encrypted in the application, and searched through a keyed blind index

`users.email` becomes a **pair** of columns:

| Column                    | Contents                                                                      |
| ------------------------- | ----------------------------------------------------------------------------- |
| `email_encrypted bytea`   | `version(1) ‖ iv(12) ‖ tag(16) ‖ AES-256-GCM ciphertext`, AAD = `users.email` |
| `email_index text UNIQUE` | `hex(HMAC-SHA256(indexKey, 'email:' ‖ lower(trim(address))))`                 |

`phone_*` is the same pair, created now and used by P11.

**Application-level, not pgcrypto.** With pgcrypto the key travels in the SQL
statement, so it lands in `pg_stat_statements`, in the server's log when a
statement is slow enough to be logged, and in the memory of a process JEIGER does
not control. Encrypting in the API means the database server never sees a key or
a plaintext: a stolen backup, a replica and a `SELECT *` by a support engineer
all yield bytes.

**The blind index is keyed, and that is not a detail.** An unkeyed `sha256` of an
email address is reversible by anyone with a wordlist — the space of real
addresses is far too small for a bare digest to protect anything. The key is an
HKDF subkey derived for this purpose alone, so the value that makes the column
searchable cannot decrypt it.

**One key file, four subkeys.** `PII_ENCRYPTION_KEY_PATH` holds 32 bytes; HKDF-SHA256
with four distinct `info` labels produces the encryption key, the blind-index key,
the IP-hash key and the device-hash key. One file to mount, one file to rotate,
and no way to reuse a key across purposes.

**The AAD is the column name.** A ciphertext lifted from one column and written to
another fails to decrypt rather than silently succeeding. It costs nothing and
turns "someone can write to the database" from "someone can swap two users'
addresses" into "someone can corrupt a row".

**Normalisation is lower-case and trim, and nothing else.** No dot-stripping, no
`+tag` removal: those are one provider's local-part rules, RFC 5321 makes the
local part the receiving server's business, and applying Gmail's conventions
everywhere would merge two genuinely different accounts at a provider that treats
dots as significant.

_Accepted cost:_ the index is deterministic, so two rows with the same index hold
the same address. That is exactly what makes the UNIQUE constraint work, and
without it a duplicate account per address is undetectable.

### 2. A session is a refresh-token _family_, and reuse revokes all of it

```
login ─▶ user_sessions row (the family)
            └─ t1 ──rotate──▶ t2 ──rotate──▶ t3   ← live
                 └─ presented again ⇒ revoke the family
```

Every use of a refresh token exchanges it for a new one and marks the old spent.
A spent token presented again means two parties hold copies — the legitimate
client and someone else — and there is **no way to tell which one is asking**. So
the response is not "reject this token" but "revoke the entire family": both
parties are signed out and the real user re-authenticates with a password the
attacker does not have. Rejecting only the replayed token would leave the
attacker's freshly rotated one working.

Marking a token spent is `UPDATE … WHERE id = $1 AND used_at IS NULL`, so two
concurrent refreshes resolve to one success and one detection. A read-then-write
would hand both a new token and detect nothing.

**The family's expiry never moves.** `security.refresh_token_ttl_days` is an
absolute lifetime from login, not an idle timeout: a rotation inherits the
session's `expires_at`, so an actively used session still requires
re-authentication on schedule.

**The families live in PostgreSQL, not Redis** — PDD §5.1 lists `sessions` under
Redis, and Redis here holds only the revocation marker (below) and nothing
durable. A revoked session that came back after an eviction is an authentication
bypass, and a device list that empties on a restart is a support ticket. PDD
§5.1's own words for PostgreSQL are "transactional truth", which a session's
revocation state is.

### 3. Revocation is checked per request, and fails open

`AUTH-3` promises "revoke all sessions", and a user who has just found someone
else in their account does not want a fifteen-minute answer. Every revocation
writes `auth:revoked:v1:<sessionId>` to Redis with a TTL equal to the access-token
lifetime, and the guard does one `GET` per authenticated request.

**If Redis is unreachable the check fails open**, logged at `error`. Failing
closed would turn a Redis blip into a total authentication outage; failing open
costs at most one access-token lifetime of continued access for a session revoked
_during_ the outage, while refresh — a PostgreSQL read — is already dead. The
exposure is bounded and visible; the alternative is not. This is the same
direction as the notification throttle and the opposite of `FlagsService`, for the
same reason in both cases: fail where a store outage does not become a product
outage, unless the thing being protected is a capability that must never leak.

### 4. Access tokens are Ed25519 JWTs whose `kid` is derived from the key

An **asymmetric** signature means `apps/game` (P59), the Next.js BFFs and any
future service can _verify_ a token without holding anything that can _mint_ one.
With an HMAC secret every verifier is also a forger.

The key id is the first 22 base64url characters of `sha256(spki DER)`. That is
the whole of "kid rotation supported": mounting a new key file is the rotation —
new tokens carry the new id, tokens signed by the outgoing key keep verifying
against `JWT_ED25519_PREVIOUS_PUBLIC_KEY_PATH` until they expire, and no registry
exists to disagree with the files on disk.

The claims are `sub`, `sid`, `jti`, `typ`, `uty`, `ver`, `iss`, `aud`, `iat`,
`exp` — **no address, no display name, no roles**. A JWT is readable by anyone
holding it and is copied into logs and browser storage by clients this codebase
does not control, and every field in it goes stale between issue and expiry.
Anything a request needs beyond identity is read server-side, which is also what
makes a suspension take effect on the next request rather than at the token's
expiry.

`typ: 'access'` is checked on verification. Not ceremony: it is what stops a token
minted for another purpose — P59's room JWT, P13's impersonation token — being
replayed at the API's front door because it happens to be signed by the same key.

### 5. Refresh, verification and reset tokens are opaque, stored as SHA-256

All three are 32 random bytes, base64url. Only `sha256(token)` is stored, so a
database disclosure yields nothing usable. Plain SHA-256 rather than Argon2
because the input is uniformly random over 2^256 — there is no dictionary to slow
down — and because the lookup must be a single indexed equality rather than a
scan of every hash.

Deliberately **not** JWTs: a JWT is verifiable without a database read, which is
exactly wrong for values that must be revocable and single-use, and it would put
an `alg` header on a value that arrives in a URL.

**The links carry their token as a path segment, not a query parameter.** A
template body is administrator input, so the notification engine renders it
through Handlebars with auto-escaping on; a caller-supplied `?token=…` comes out
as `?token&#x3D;…`. An HTML parser decodes that again, so the `href` works — but a
plain-text alternative and anything copying the raw source do not, which is the
hazard ADR-016 records for the three URLs the _engine_ builds. Marking a caller's
variable `SafeString` would disable escaping on a value the engine cannot vouch
for. A base64url token in a path segment contains no `=`, `?` or `&` at all.

### 6. Argon2id parameters are constants; the minimum password length is a config row

`@node-rs/argon2` at OWASP's recommended minimum — 19 MiB, `t=2`, `p=1`. The cost
is a security control, so it lives in code for the same reason `THROTTLE_BUCKETS`
does: raising it under attack should not wait on a database write, and lowering it
is not something an administrator should do from a web form. `security.password_min_length`
_is_ a product rule and is a config row, with a schema floor of 8 (NIST SP
800-63B) that a row may only tighten.

A stored hash carries its own parameters, so changing them invalidates nothing:
`needsRehash` notices on the next successful login and upgrades the row in place —
the plaintext exists only at that moment.

**A failed login costs the same as a successful one.** An unknown address still
runs a verification against a stored dummy hash. Without it "unknown address"
answers in microseconds and "wrong password" in ~50 ms, and `/auth/login` becomes
an account-existence oracle that no amount of identical JSON can close.

### 7. Registration availability: three config rows, and an unanswered dimension does not match

Feature map §1's "Enable/disable registration by country & platform" becomes
`auth.registration_enabled`, `auth.registration_countries` (`{mode: all|allow|deny,
countries[]}`) and `auth.registration_platforms`. No code branches on a country
name — the CLAUDE.md rule.

A rule that restricts nothing asks nothing of the caller: with the shipped
defaults a request stating neither country nor platform registers normally. The
moment an administrator _does_ restrict a dimension, a caller who will not answer
it is refused — the same rule `FlagsService` applies to targeting, because a
restriction anyone can escape by omitting a field is not a restriction.

The refusal names which of the three rules applied and never its contents: the
list is the platform's rollout plan.

### 8. Login before verification is allowed, behind a config row defaulting off

Neither the PRD nor feature map §1 states a rule. `auth.require_verified_email_for_login`
defaults **false**, which is the reversible choice: turning it on later is a
config write, whereas shipping it on strands every account whose verification mail
bounced with no self-service path until P12 adds support-assisted recovery.
Recorded as PRD §12 question 17.

### 9. `users.status` is four values, and verification is not one of them

`active | suspended | banned | deleted`. Feature map §1 names the transitions an
administrator makes ("suspend, ban, unban, reinstate") and `AUTH-6` names deletion
with its 28-day window, which is why `deleted` is a status and not only a
timestamp — a restorable account still has rows and every read path needs one
field to test.

Verification is a **timestamp**, not a status. Folding them together would mean a
suspended user who then verifies their address silently becomes active again.

### 10. Four Account notification templates are wired, and the welcome fires on verification

`account.verification` and `account.password_reset` are what P10 asks for; the
latter is added to the catalogue here, because `AUTH-3` requires a reset and
feature map §32's example list happens not to mention it.

`account.registration` (the welcome) and `account.security_alert` were written and
enabled by P09 with nothing sending them. They are wired here so they are not
templates that look live and are not. The welcome fires on **successful
verification** rather than at registration, so it lands in an inbox just proven to
work and a new user does not receive two emails in the same second. Recorded as
PRD §12 question 18.

A notification failure never fails the thing it announces: a registration whose
welcome could not be enqueued is still a registration, and a reset whose alert
failed is still a completed reset.

## Consequences

- **Every account lookup goes through the blind index.** A future "search users by
  partial email" in the admin console cannot be a `LIKE`; it will need either an
  exact-address check or a decrypting batch job. That is the deliberate cost of an
  unreadable column and is worth stating before P13 wants the feature.
- **Rotating `PII_ENCRYPTION_KEY_PATH` requires re-encrypting `users`.** The
  envelope carries a version byte from the first row precisely so that a two-key
  migration is a decode branch rather than an un-decryptable table.
- **A racing double-refresh from one honest client logs it out.** It is
  indistinguishable from a replay, and OAuth 2.0's security BCP takes the same
  position. Clients must not refresh concurrently.
- **`roles` is empty on every principal until P13.** `AdminGuard` has read
  `request.user.roles` since P07, so every `@AdminOnly()` route continues to answer
  403 — authentication starting to work does not open the admin surface. What
  changes is that `/admin/*` now answers 403 rather than 401, and
  `admin_audit.actor_id` is real for the first time.
- **`JWT_ACCESS_TTL_SECONDS` and `JWT_REFRESH_TTL_SECONDS` are removed from the
  environment schema.** They were declared in TASK-002, before TASK-007's config
  catalogue existed; the implementation reads
  `security.access_token_ttl_minutes` and `security.refresh_token_ttl_days`
  instead, because a token lifetime is a product rule an administrator tunes
  (PDD §21). A variable that is declared, documented and ignored is exactly the
  drift `env.schema.ts`'s own header warns about, and two sources for one number
  eventually disagree.
- **Key material is a boot-time dependency.** `api-core` refuses to start without
  the signing pair and the PII key. That is the right posture — a deployment
  without a signing key can never work — and it means a clean checkout needs
  `pnpm --filter api keys:dev` before `pnpm dev`, and the test suites generate an
  ephemeral set per run rather than committing a fixture key.

## References

- PRD `AUTH-1`, `AUTH-3`; PRD §12 questions 17–18 and §12.1
- PDD §5.2 (`users`), §15 (Auth, Invitation links, PII), §5.1 (storage assignment)
- Feature map §1
- ADR-014 (`security.*` keys, "a config row may only tighten a control")
- ADR-016 (Handlebars escaping of engine-built URLs; the transactional bypass)
- NIST SP 800-63B §5.1.1.2 (password length); OWASP Password Storage Cheat Sheet (Argon2id parameters)
