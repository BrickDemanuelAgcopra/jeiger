# ADR-018 — Phone and OTP, social identity, CAPTCHA, and what a mode is

**Status:** Accepted · **Date:** 2026-09-07 · **Prompt:** P11 · TASK-011
**Superseded in part by:** [ADR-175](ADR-175-telnyx-sms-and-voice.md) — §4's vendor only: the voice OTP is a Telnyx TeXML call logged as `telnyx-voice` (TASK-111); the rest of §4 stands.
**Requirements:** PRD `AUTH-1` (phone and social paths), `AUTH-2`, `AUTH-4` (CAPTCHA), `AUTH-5` · **Design:** PDD §5.1 `otp_codes`, §5.2 `profiles`, §6 step 3, §15 · **Feature map:** §1

## Context

P10 shipped the email half of `AUTH-1` and all of `AUTH-3`. P11 closes the four
holes it left, and each one is a sentence in the documents that implies a great
deal more:

- `AUTH-1`: _"Register via email **or** phone"_ — which P10 could not honour,
  because `users.email_encrypted` was `NOT NULL`.
- `AUTH-2`: _"OTP with configurable length, expiry, retry and resend limits,
  voice fallback"_ — five settings, none of them with a documented number, plus
  PDD §15's _"OTP rate-limited per phone/IP"_, which is a different limit again.
- `AUTH-1`: _"social login with Google, Apple, Facebook"_ — three providers that
  are not the same kind of server, and no statement anywhere of what a provider's
  assertion is allowed to do to an existing account.
- `AUTH-5`: _"Date Mode toggle with defined effect on matches and chats"_ — the
  effects named nowhere, and PDD §6's `mode` step waiting for something to call.

This record fixes the answers, and every one of them is a config row rather than
code, so product or legal can reverse it without a deploy.

## Decision

### 1. An account holds an address, a number, or both — never neither

`users.email_encrypted` and `users.email_index` become nullable, under

```sql
CHECK (email_index IS NOT NULL OR phone_index IS NOT NULL)
```

plus one CHECK per pair (`(encrypted IS NULL) = (index IS NULL)`), because a
ciphertext with no index is a row nothing can find and an index with no
ciphertext is a row nothing can read back.

The rule is in the database rather than in a service for the reason every other
CHECK in this schema is: it has to hold for a restored dump and a hand-written
`INSERT`. `UserStore.NewUser` says the same thing in the type system, so a caller
cannot even express the row the CHECK would reject.

The existing UNIQUE index on `email_index` keeps working unchanged: PostgreSQL
treats NULLs as distinct, so any number of phone-only accounts coexist.

**A phone registration still sets a password.** `AUTH-1` offers phone as an
alternative _identifier_, not as an alternative to holding a credential — an
account whose only way in is an SMS belongs to whoever holds the SIM, and
`AUTH-3`'s login and password reset would have nothing to act on.

### 2. One-time codes live in Redis, hashed, and nothing readable survives a snapshot

PDD §5.1 assigns `otp_codes` to Redis and it is the right store: a code is
written once, read at most `auth.otp_max_attempts` times, must stop existing
after `auth.otp_expiry_minutes` whether or not anyone returns for it, and is
worthless the moment it is spent. A PostgreSQL table would need a sweeper, an
index and a migration to hold something with a ten-minute life.

Three things are true of what is stored:

| Value      | Form                                                      | Why                                                                            |
| ---------- | --------------------------------------------------------- | ------------------------------------------------------------------------------ |
| the code   | `hex(HMAC-SHA256(otpKey, challengeId ‖ ':' ‖ code))`      | a six-digit code has a million values; an unkeyed digest is reversed instantly |
| the number | the same AES-256-GCM envelope `users.phone` holds, base64 | Redis has no column encryption and its snapshots are not the database's        |
| every key  | the challenge id, or the phone's **blind index**          | a key named after a number is a number in every RDB file                       |

`KeyMaterial` gains a fifth HKDF subkey (`jeiger:otp:code-hash:v1`) for the code
hash, so the key that can confirm a code cannot compute the blind index that
finds the account. Comparison is `timingSafeEqual`, for the reason
`BlindIndex.equals` exists.

**The attempt and resend counters are `INCR`, not fields of the record.** A
read-modify-write would let two concurrent guesses both read "4 used" and both
write "5", which is how a limit of five becomes a limit of however many requests
fit in a round trip.

### 3. Five OTP limits, and they are not the same limit

| Config key                         | Default | Bounds                                      | Reset by                   |
| ---------------------------------- | ------- | ------------------------------------------- | -------------------------- |
| `auth.otp_length`                  | 6       | digits in a code                            | —                          |
| `auth.otp_expiry_minutes`          | 10      | how long a code lives                       | —                          |
| `auth.otp_max_attempts`            | 5       | wrong guesses at one code                   | asking for a new challenge |
| `auth.otp_resend_limit`            | 3       | copies of one challenge                     | asking for a new challenge |
| `auth.otp_resend_cooldown_seconds` | 60      | how fast copies may follow                  | waiting                    |
| `auth.otp_max_per_phone_per_hour`  | 5       | messages to one number, across challenges   | the hour                   |
| `auth.otp_max_per_ip_per_hour`     | 20      | messages from one origin, across challenges | the hour                   |
| `auth.otp_voice_fallback_enabled`  | true    | whether a spoken code is offered            | —                          |

The last two are PDD §15's, and they exist **because** the first three all reset
when a caller starts over. Without them "three resends" means "three per
challenge, and challenges are free", which is an unbounded Twilio invoice — and
SMS pumping is a fraud whose revenue _is_ that invoice. They key off the phone's
blind index and the hashed IP, never the values themselves, and they **fail
closed**: an unreachable Redis refuses rather than waves through, which is the
opposite of the notification throttle and for the opposite reason — a failed
check here costs real money to an attacker's benefit.

A resend never moves the expiry. It is a second copy of the same challenge, not
a new one; extending the window would make `auth.otp_expiry_minutes` mean "ten
minutes after the last of however many resends", which is not a limit. It is
checked against **both** hourly ceilings as well as the per-challenge cap and
cooldown: a resend is a message, and leaving the origin out would make the
per-IP ceiling bypassable by anyone willing to press "resend" instead of
"start".

The numbers are working defaults (PRD §12 question 19), chosen against one
criterion: the tightest a person entering a code they actually received will
never notice.

### 4. The voice fallback is not a fifth notification channel

The SMS goes through `NotificationsService.trigger({channels:['sms']})` like
everything else. The call does not: it is one user pressing "call me instead"
and waiting for the answer, so it is a single synchronous call through
`VoiceOtpService`, which the notification module exports as its second port.

Adding `voice` to `NOTIFICATION_CHANNELS` would mean a queue, a processor, a
preference row, a template row per locale and a `notification_preferences`
toggle — for a path nobody has a _preference_ about. It is a retry of the SMS by
another route, chosen deliberately, in the moment. So it reuses the `account.otp`
SMS template — same copy, same locale ladder, same administrator edit — spaces
the digits for speech, and writes a `notification_log` row on channel `sms` with
provider `twilio-voice`. Every refusal is logged too, because "the call never
came" is exactly the question support gets.

A call that cannot be placed falls back to an SMS rather than failing: the user
asked for a code, and a code is what they get by whichever route works.

### 5. Social login: the `sub` is the identity, and an unverified address may not adopt an account

`user_identities(user_id, provider, subject, email_index, linked_at, last_used_at)`
is not in PDD §5.2 and has to exist all the same (PRD §12 question 20): a
provider identifies a person by an opaque `sub`, and Apple's private-relay
address can be switched off while Google's can be changed. Storing only the
address would silently unlink an account the day its owner edited it.

Two UNIQUE indexes, each preventing a different confusion: `(provider, subject)`
stops two JEIGER accounts claiming one Google account, `(user_id, provider)`
stops one account holding two Google links, which would make "unlink Google"
ambiguous. The provider's asserted address is stored as a **blind index only** —
what the table needs it for is a lookup, not a disclosure.

The linking rules, which the documents do not state:

| Situation                                              | Result                            |
| ------------------------------------------------------ | --------------------------------- |
| `(provider, subject)` already linked                   | sign in as that account           |
| no link, address **verified**, matches an account      | link and sign in                  |
| no link, address verified, no account                  | create the account, no password   |
| no link, address **unverified** but matches an account | refuse — `link_requires_password` |
| no link, provider returned **no** address              | refuse — `email_required`         |
| unlink that would leave no way in                      | refuse — `last_credential`        |

**Auto-linking on an unverified address is an account-takeover primitive.** A
provider that lets a user claim an address without proving it would otherwise
hand over any JEIGER account whose address an attacker knows. The refusal tells
the user to sign in with their password first and connect the provider from
settings — the same act, with the proof attached.

**A provider that returns no address is refused** rather than given a row with
neither identifier, which `users_identifier_check` forbids and which nobody
could recover, reset or contact.

**What `email_verified` means, per provider.** Google sends a boolean. Apple
sends a boolean _or_ the string `"true"`; reading only the boolean would treat
every Apple account as unverified and so refuse every Apple sign-in whose
address already has an account. Facebook publishes no such claim anywhere, and
only ever returns an address it has confirmed, so a returned address is treated
as verified (PRD §12 question 22) — an administrator who disagrees turns the
provider off, which is a config write.

**Three providers, two shapes.** Google and Apple publish usable discovery
documents. Facebook's advertises only `id_token` response types and carries **no
`token_endpoint` at all**, so the authorization-code flow cannot be driven from
it: it is configured by explicit endpoints — its Graph API version included, so
bumping it is a config write rather than a deploy — and its identity comes from
a Graph call. `oauth.providers` is shaped around exactly that split.

**Apple's client secret is minted per exchange.** It is an ES256 JWT signed with
a mounted `.p8`, valid for five minutes rather than Apple's six-month maximum,
because a secret that lives for one exchange cannot be replayed out of a log.
Building an _authorization URL_ mints nothing: only the token endpoint sees a
secret, and reading a key file to produce a redirect would break a sign-in page
over something only the exchange requires.

PKCE and `state` on every flow, a `nonce` for every provider that issues an ID
token. The verifier, nonce and — critically — whether the flow was started to
_link_ rather than to sign in live in Redis under the `state` for ten minutes,
and the callback deletes the record. `linkToUserId` is written at **start**
because a callback arrives from a browser redirect that may carry no session,
and trusting a claim in it would let anyone attach their provider account to
somebody else's.

### 6. OAuth client secrets are environment values, not config rows

The P11 prompt says provider config "(keys, enabled)" is stored in
`oauth.providers`. CLAUDE.md overrides, and admits no exception: _"No hardcoded
secrets — env/`ConfigService` only"_. The `config` table is admin-editable and
API-readable, so the split is by sensitivity:

- **`oauth.providers`** (config): `enabled`, `clientId`, `issuerUrl` or
  `endpoints`, `scopes`, `redirectUri`. All of it public or operational, all of
  it what feature map §1 means by "OAuth provider config".
- **the environment**: `GOOGLE_OAUTH_CLIENT_SECRET`,
  `FACEBOOK_OAUTH_CLIENT_SECRET`, and for Apple `APPLE_OAUTH_TEAM_ID`,
  `APPLE_OAUTH_KEY_ID`, `APPLE_OAUTH_PRIVATE_KEY_PATH`.

A provider whose secret is not deployed resolves **disabled**, so a
half-configured environment renders no button that cannot work. Every provider
ships off, because the OAuth applications are created per deployment.

TASK-002's single unread `OIDC_*` trio is replaced rather than kept, on the
precedent TASK-010 set when it removed the unread JWT TTL variables.

### 7. CAPTCHA fails closed, and `none` is a provider

`security.captcha_provider` (`none` | `turnstile` | `hcaptcha` | `recaptcha`)
and `security.captcha_required_on` (default `['registration','otp_resend']`).
`none` is a first-class value rather than an absent setting because "which
provider" and "is it on" are the same question, and two settings that can
disagree is a state somebody eventually ships.

One adapter covers all three vendors: the difference between them is a URL. A
reCAPTCHA v3 score below 0.5 — Google's own documented default — is a bot even
when `success` is true; an absent score means "this vendor does not score", not
zero.

**A provider that cannot be reached refuses the request.** A CAPTCHA that can be
bypassed by making the vendor unavailable is not a control. The escape hatch is
deliberate and documented: one config write sets the provider to `none`. The one
case that does _not_ fail closed is a provider selected before its secret is
deployed — an ordinary ordering mistake during a rollout, logged at `error` and
treated as `none`, because refusing every registration until someone notices is
the worse answer.

### 8. Date Mode is a `profiles` column, and the `mode` step is a registry

PDD §5.2 puts `dating_enabled` on `profiles`, and P18 · TASK-018 owns that table.
Putting the toggle in `identity` would have made `profiles` a table two modules
write, which CLAUDE.md's module rule forbids — so P11 opens `modules/profile`
with exactly one slice, and P18 extends the same module and the same row. The
migration creates only the columns this slice uses.

`profile` never reads `users`: the `AUTH-2` precondition arrives as
`Principal.phoneVerified`, which the guard already establishes from the row it
already loaded. The profile row is created lazily on the first toggle, so
registration stays a single-module transaction.

**Turning the mode off is never blocked.** The precondition guards enabling
only: a user whose number stopped being verified must still be able to leave, and
a toggle that can be entered but not left is not a toggle.

**The effects are data.** `dating.mode_off_effects` defaults to
`{hiddenFromCandidates: true, pauseMatchTimers: true, chatsReadable: true,
chatsWritable: false}`. The first three are the P11 prompt read literally; the
fourth is the one the documents do not answer and P67's chat gate will have to
(PRD §12 question 21). `false` is the reading "readable" invites, and it is the
reversible direction.

**PDD §6 step 3 is a registry, not a service.** The PDD gives two examples of
what "mode" means — "Date Mode on? category venue-capable?" — and they belong to
`profile` and `business`. So `EntitlementModule` opens with
`ModeEligibilityRegistry`, `DatingModeHook` registers into it at boot, and P14
builds `can()` on top rather than importing every module that contributes a
mode. A key no hook claims is eligible; every claiming hook must pass; a hook
that cannot answer **denies**, because a `dating.*` capability leaking to an
account that never turned the mode on is what `AUTH-5` exists to prevent.

`DATE_MODE_GATED_KEYS` is the prompt's list — every `dating.*` key by prefix,
plus `event.create.date` and `rps.challenge` — resolved against `FEATURE_KEYS`,
so a key renamed in the catalogue is a compile error rather than a gate that
quietly stopped applying.

`PUT /me/mode/dating` carries no `@Requires()`, and that is not an omission:
gating the toggle on the mode it sets would make the mode impossible to turn on,
and `FEATURE_KEYS` has no key for "may change your own settings".

## Consequences

- **`AuthenticatedUser.email` is nullable and `phone` is new.** Every client that
  renders an account has to handle both; `apps/web` (P28) and `apps/mobile`
  (P34) are the first to.
- **`user.mode_changed` is on the bus.** P21's indexer, P65's candidate
  generation and P67's match timers consume it; none of them has to be imported
  by the toggle, which is the point.
- **Registration availability moved to `RegistrationAvailability`.** Both ways of
  creating an account consult it, which is what makes it a rule rather than a
  rule with a bypass.
- **`IdentityModule` exports a second thing.** `CaptchaService`, so the global
  `CaptchaGuard` behind `@RequiresCaptcha()` resolves from the composition root
  exactly as `JwtAuthGuard` resolves `IdentityService`. It reaches no account
  data: its whole surface is a config lookup and an HTTP POST to a vendor.
- **A deployment must supply OAuth applications and CAPTCHA keys** before either
  feature does anything. Both ship off, and both report themselves unavailable
  rather than failing, so that is a deliberate state rather than a broken one.
- **`openid-client`'s `exchange()` has no unit coverage.** It is a round trip to
  a provider's token endpoint; its testable core — claim reading, the Apple
  secret, the authorization URL — is covered, and the round trip belongs to a
  staging smoke test.

## Alternatives considered

**Store the OTP in PostgreSQL.** Rejected: PDD §5.1 says Redis, and a table
holding a ten-minute value needs a sweeper, an index and a migration for nothing.

**Add a `voice` notification channel.** Rejected: see §4. It would be five new
moving parts for a path with no preference attached to it.

**Match a social identity on the email address alone.** Rejected: Apple's relay
address can be switched off and Google's can be changed, so the account would
silently unlink itself. The `sub` is the identity.

**Auto-link an unverified provider address to an existing account.** Rejected:
it is a takeover primitive, and the cost of refusing is one extra sign-in.

**Put Date Mode on `users`, or on an identity-owned `user_modes` table.**
Rejected: PDD §5.2 names `profiles.dating_enabled`, and the second option would
need a P18 migration to reconcile. Opening `modules/profile` with one slice costs
nothing and keeps the table single-owner.

**Give `can()`'s `mode` step a single service.** Rejected: PDD §6's own examples
span two modules, so the second contributor would have had to change the first.
