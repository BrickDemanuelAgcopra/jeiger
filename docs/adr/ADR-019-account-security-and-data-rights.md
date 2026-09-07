# ADR-019 — Second factors, and what happens when somebody asks for their data

**Status:** Accepted · **Date:** 2026-09-07 · **Prompt:** P12 · TASK-012
**Requirements:** `AUTH-4` (2FA, passkeys), `AUTH-6` (deletion, restore, erasure, GDPR/CCPA export), `AUTH-8` (activity trail)
**Refs:** PDD §15 Compliance · Feature map §1, §38 · CLAUDE.md (Background work, Backend) · Supersedes nothing; extends [ADR-017](ADR-017-identity-and-sessions.md) and [ADR-018](ADR-018-phone-oidc-and-modes.md)

---

## Context

Three requirements land together in P12 because they share one property: each of
them is a promise the platform makes to a person about their own account, and
each fails *silently* when it is got wrong. A second factor that can be skipped
is not a second factor. An erasure that misses a table is a compliance failure
nobody can see from the outside. An export that omits a module's rows looks
exactly like an export of a user who had no such rows.

The design documents give the *what* and almost none of the numbers. PRD
`AUTH-4` is one sentence; `AUTH-6` names the 28-day window and nothing else;
`AUTH-8` says "where lawful" and leaves the mechanism open. What follows is
therefore mostly a record of decisions taken to fill those gaps, each with the
reversible direction chosen where one existed.

---

## Decisions

### 1. A pending second factor is not a session

`POST /auth/login` answers **either** a token pair **or** an
`MfaChallengeResponse` — never both. When a factor is required the caller holds
an opaque, five-minute, single-use `mfaToken` and nothing else: no access token,
no refresh token, no `user_sessions` row.

The alternative — issue the session and set a flag saying "also ask for a code"
— makes two-factor authentication a *screen*, and a screen is something a client
can skip. There is nothing to skip to here, because nothing exists yet.

The pending login lives in Redis rather than in a signed token for the same
reason a refresh token does (ADR-017): it has to be single-use and revocable,
and a self-contained token is neither.

### 2. The TOTP secret is encrypted; everything else is hashed

Every other credential in `identity` is stored as a one-way digest, because the
server only ever *checks* it. A TOTP verifier has to recompute the code, so the
secret has to come back — it therefore goes through `PiiCipher` under its own
AAD (`user_totp.secret`), the same AES-256-GCM envelope `users.phone` uses.
Recovery codes go the other way: 125 bits of Crockford base32 each, so a plain
`sha256` suffices and no key is involved.

Crockford's alphabet is not decoration. These are read off a printed sheet by
somebody who has just lost their phone, so `O` decodes as `0` and `I`/`L` as `1`
— the transcription errors people actually make, handled rather than rejected.

**Working defaults** (PRD §12 question 25): ten codes; RFC 6238 parameters
(SHA-1, 6 digits, 30 seconds, ±1 step) as **constants**, not config rows —
they are what every authenticator app implements, both ends must agree exactly,
and changing one breaks every enrolled device at once.

### 3. A TOTP code works exactly once

RFC 6238 §5.2, and the reason is concrete: a code is valid for a whole 30-second
step, so the digits somebody read over a shoulder — or phished thirty seconds
ago — still verify. `user_totp.last_used_counter` records the step that was
accepted and the update is conditional (`WHERE last_used_counter < :counter`),
so two requests carrying the same code in the same window produce one success
and one refusal.

### 4. "Biometric fallback" is recorded, not invented

WebAuthn's BE/BS flags come back as `credentialDeviceType` and
`credentialBackedUp` and are stored. They are the difference between a
credential that survives a lost phone (`multi_device`, backed up into a
platform keychain) and one that dies with the hardware (`single_device`). Two
things act on it:

- the settings screen shows which kind each passkey is, because the user is the
  one deciding whether to keep their password;
- `MfaService` refuses to remove a passkey that is the account's **only**
  credential — no password, no linked provider, no other passkey. That is the
  rule `OAUTH_DENY_REASONS.last_credential` already states for social unlinking,
  and it is what stops the platform manufacturing unrecoverable accounts.

`requireUserVerification` is **false** on both verification paths. A platform
authenticator falls back to the device passcode when a fingerprint fails, and
some roaming keys cannot do user verification at all; demanding it would turn
"add a passkey" into "add a passkey if your hardware is new enough". What the
authenticator actually did is recorded; the *policy* about whether that is
strong enough is `MfaService`'s, not the parser's.

### 5. A non-zero signature counter must increase

An authenticator that reports a counter increments it on every assertion, so a
value at or below the stored one means a cloned credential. Many passkeys —
Apple's among them — report a constant zero. The rule is therefore "a **non-zero**
counter must move", which is what WebAuthn L3 §6.1.1 actually asks for; refusing
zero would refuse most of the credentials the feature exists to support.

### 6. The relying party comes from configuration, never from the request

`auth.webauthn` holds `rpId`, `rpName` and `origins`, and all three default to
empty and are derived from `notification.web_base_url` and `site.name` — so a
fresh checkout and a preview environment work with no extra configuration.

Deriving them from the request's `Host` header would be easier and wrong: a
request arriving through a second hostname would silently mint credentials
nobody can use from the first. **Changing `rpId` after passkeys exist
invalidates every one of them**, which is why it is one explicit value with one
meaning.

The derivation deliberately does not compute a registrable domain by stripping
labels — that needs the Public Suffix List, and getting it wrong produces
credentials that verify in development and vanish in production. The host of the
base URL *is* a valid RP id for any origin at that host; anything broader is a
deployment's decision.

### 7. `auth.business_2fa` ships `optional`, and a `required` policy does not lock anybody out

PRD `AUTH-4` offers both and names neither as the default. `optional` is the
reversible one: turning it on later prompts every business account to enrol at
its next sign-in, while shipping `required` would lock out every business
account created before anyone could.

For the same reason, an account under a `required` policy that has enrolled
**nothing** is let through. Refusing it would lock somebody out of the very
screen where they would enrol. `MfaStatusResponse.setupRequired` is how the
client is told to insist, and P13's admin console is where an operator sees who
has not.

### 8. Deletion stamps its deadline on the row

`restore_until = now + privacy.deletion_restore_window_days`, computed once at
deletion. The sweep reads the column and never the config row, so an account
deleted under a 28-day rule keeps the 28 days it was promised even if an
operator later shortens the window.

Deleting revokes **every** session including the caller's own, and re-asks for
the password. Not because the session is in doubt — because after 28 days this
cannot be undone by anybody, and a borrowed unlocked laptop should not be
enough. An account with no password (P11's social-only case) is not asked for
one; the deletion email reaches its owner either way.

Restore is a **link**, not a route: a deleted account cannot authenticate, which
is what the status is for. So `user_tokens` gains a third purpose,
`account_restore`, under the same hashed/expiring/single-use rules as a reset
link — and its TTL is the restore window itself, because a link that expires on
day two of twenty-eight is a promise the email does not keep.

"Immediate erasure" requires the account to be deleted first. The window is the
safety net and waiving it is a second, separate decision; one mis-click must not
do both.

### 9. Erasure is a registry, not a service that knows every table

PDD §15 wants "hard erasure across Postgres, Cassandra, search and object
store". The obvious implementation — one service listing every table — is the
one CLAUDE.md forbids, and it is also the one that rots: every later prompt that
stores something about a person would have to remember to edit a file in
`modules/identity`, and **nothing would fail if it did not**.

So `infra/data-rights/` holds a `DataRightsRegistry`, and a module that holds
personal data registers a contributor in its own `onModuleInit` — exactly as
`ModeEligibilityRegistry` works for PDD §6 step 3.

**Erase and export are one interface with two methods, deliberately.** They are
two sides of the same obligation, and a module that implements one and forgets
the other is a compliance gap nobody notices: an export that quietly omits a
module's rows and an erasure that quietly leaves them are the same bug seen from
two directions. One interface means the compiler asks for both.

The registry lives in `infra/` because both halves — the module that runs the
sweep and the modules that contribute — must see it, and `infra` is the layer
they all already depend on. Same shelf as `EventBusPublisher`.

### 10. PostgreSQL is deleted last, and the receipt is written before it

Order: object storage → search → this module's Cassandra partition →
contributors → **receipt** → PostgreSQL. Two properties follow:

- a failure anywhere before the last step leaves an account that is still
  findable and still `deleted_at`-stamped, so the next sweep picks it up. The id
  would still be in the job payload either way; what deleting first would destroy
  is any way to tell an operator *which* account had failed.
- a crash between the receipt and the delete leaves evidence of an erasure that
  the retry then completes, rather than an erasure with no record.

The receipt is an `admin_audit` row — append-only by database trigger — holding
counts and an id and no field of anybody's data. It is the one thing about the
account that survives, and that is deliberate: "prove you erased me" is a right
too.

**Redis is not in the list**, and that is a decision rather than an omission.
The only per-account keys are session revocation markers and OTP challenges, all
with TTLs measured in minutes and none holding an identifier — the OTP counters
are keyed by blind index and the challenges by uuid.

**`suppression_list` is not erased either.** Its rows are keyed by
`address_hash` and are facts about an *address*: a hard bounce, a spam
complaint. Deleting one because the account that happened to hold that address
was erased would resume mailing somebody who asked to stop.

### 11. The export has a fixed frame and an open middle

The sections `identity` owns — the account, its credentials' *existence*, its
devices, its sessions, its `AUTH-8` history — are declared and strict in
`DataExportManifestSchema`. Everything another module holds lands under
`modules[<module name>]`, validated by a schema that module exports, and
`incompleteSections` names any that could not be built.

Naming twenty-eight future modules' field shapes in a file that ships to
browsers would be worse than useless; a hole that *says* it is a hole is
answerable, while a silent omission is not.

**No secret is in it and no secret's absence is hidden.** No password hash, no
TOTP secret, no public key, no recovery-code digest, no blind index, no
ciphertext — but `passwordSetAt`, `totpEnabledAt`, `recoveryCodesRemaining` and
the passkey list are all there. What the subject is entitled to know is that
these exist and when.

Media is a **manifest**, not an attachment: a base64 gallery inside a JSON
document is 55 MB of string no tool opens. Each object is named with its size,
its type and a digest, and the bytes stay in the bucket.

### 12. The download is an application token, not a signed URL

`StorageService` caps a signed URL at an hour and is not argued with.
`AUTH-6`'s "signed, expiring download" has to survive an email round trip and a
weekend, so the link carries 256 bits of `randomBytes`, only its `sha256` is
stored, the endpoint checks it against `download_expires_at`, and *then* a
five-minute signed URL is minted.

Three things follow, all of them the point: the bucket's ceiling is never
widened; revoking a download is one `UPDATE` where a signed URL already in an
inbox cannot be recalled; and the object store never sees a long-lived
signature.

The token is deliberately **not** consumed on use — a "download" that works once
fails the moment a mail client prefetches the link — and the export is written
under `users/<id>/exports/`, so an erasure deletes it by prefix without knowing
exports exist.

**Working defaults** (PRD §12 question 25): `privacy.export_download_ttl_hours =
72` and `privacy.export_cooldown_hours = 24`. The second is GDPR Art. 12(5)'s
allowance for manifestly excessive repeat requests, and it exists because an
export is a full read of every store for one account — cheap to ask for,
expensive to serve.

### 13. Lawful basis fails closed, and the decision is on the row

`privacy.location_history_lawful_basis` is **region**-scoped and defaults
**false**. No country on the request, no row for that country, or a config store
that cannot answer at all — every one of those records no location. A country
whose rules nobody has checked must not have its users' locations recorded while
somebody checks, and it is region-scoped so that enabling it is a decision taken
one jurisdiction at a time, which is what "lawful basis" means.

`lawful_basis` is written on **every** row, true or false. A null country with
the flag beside it says "we deliberately did not record this"; a null country
with no flag is indistinguishable from a geolocation lookup that failed, and the
two call for opposite responses when a user asks why their history is empty.

**No IP address is on the trail in any form, not even hashed.**
`user_sessions` already holds a keyed hash for the one support question that
needs one; repeating it per action would build the location history this flag
exists to govern, in a store that has no column encryption.

### 14. `api-worker` becomes a real deployable

PDD §16 has listed it since P06 and `worker-entrypoint.ts` has stood in for it
since, waiting for work. The nightly erasure sweep and the export builder are
that work, so `IdentityModule` gains `forRoot({ processors })` — the same split
`NotificationModule` uses — and `src/worker.ts` becomes a real Nest application
context.

The sweep is a BullMQ **job scheduler** rather than a cron container: the
schedule lives in Redis under a stable id, so twenty worker pods produce one
schedule and one job where twenty `setInterval` timers would produce twenty
concurrent sweeps of the same table. It is registered only where
`processors: true`, because a schedule with no worker is a queue that fills up
silently.

One consequence worth stating: **the registry is built from whatever the process
instantiated.** A module whose contributor is not in `api-worker.module.ts` is a
module whose rows survive an erasure, silently. That is the one thing to check
when adding a module to `AppModule`.

---

## Consequences

- Two dependencies, both pinned exactly: `@simplewebauthn/server@14.0.1` and
  `otpauth@9.5.2`. Both APIs were read from the installed types rather than from
  memory; v14 renamed `authenticator` to `credential` on
  `verifyAuthenticationResponse`, which is the kind of thing a memorised
  signature gets wrong.
- `workerEnvSchema` splits: `api-worker` gains `authEnv` (the export decrypts
  PII) and `opensearchEnv` (the erasure writes search).
  `notification-worker` keeps the narrower contract.
- The integration harness gains a MinIO container. "Erasure removes rows in
  every store" is the acceptance criterion, object storage is one of the four,
  and only a real bucket can prove an object is gone.
- `user_tokens.purpose` gains `account_restore`; the CHECK constraint is
  replaced rather than dropped, because a closed set that is briefly open is a
  set a concurrent write can escape.
- PRD §12 question 23 ("remove my phone number") is **still open**. P12 owns
  deletion, and deletion is not the same as removing one identifier from a live
  account — an account holds an address, a number, or both, and the endpoint
  that removes one has to decide what happens to Date Mode. It is recorded, not
  guessed.
