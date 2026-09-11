# ADR-037 — Consumer account surfaces: profile, settings, notifications, messaging and friends

**Status:** Accepted · **Date:** 2026-09-11 · **Prompt:** P30 · TASK-030
**Requirements:** `PROF-1`, `PROF-2`, `PROF-4`, `PROF-5`, `AUTH-3`, `AUTH-5`, `AUTH-6`, `AUTH-8`,
`NOT-1`, `SOC-1` · feature map §1, §2, §19, §32

## Context

P28 shipped the `apps/web` shell and P29 the discovery surfaces. What was missing was everything
belonging to **the account itself** — the profile a person edits and others read, the settings that
govern it, the notifications they receive, the messages they send and the people they are connected
to.

Every API these surfaces need was finished: `profile` (P18), `identity` account/MFA/sessions/activity
(P10–P13), `notification` preferences and inbox (P09), `social` friends/follows/blocks/conversations
and the two WebSocket namespaces (P24), `content` media (P17). **One capability did not exist and
was added** — change of email address — and five defects were found in code this prompt consumes.

## Decisions

### 1. Live messages reach the browser as SSE relayed through the BFF

`ChatGateway` authenticates from `handshake.auth.token`, and ADR-035's boundary is that an access
token never reaches script. Those two are only compatible if something holding the cookie opens the
socket, so `GET /api/chat/stream` reads it, connects `socket.io-client` **server-side**, and writes
what arrives down a `text/event-stream` response. Same origin, so `connect-src 'self'` already
allows it and the CSP needed no change.

The alternative — minting a short-lived token for the browser — would have put a bearer credential
in JS memory on every page with a thread open, which is the thing the BFF exists to prevent.

**One socket per viewer, not per thread.** `handleConnection` joins `userRoom(principal.id)` and
`messageCreated` emits to the conversation room _and_ to each participant's own room, so a single
connection already receives `message:new` for every conversation the viewer is in. Joining a
conversation room is needed only for `conversation:typing` and `conversation:read`, which is what
the optional `?conversationId=` is for. `/ws/notifications` is relayed down the same response,
because `EventSource`'s per-origin limit is six and two streams would buy nothing.

Every outcome is a **200**. A browser retries an `EventSource` on any non-200, so answering 401 to a
signed-out visitor would be a reconnect loop rather than an error anybody sees; the stream opens,
says `relay:closed`, and ends.

### 2. The relay is receive-only, and typing is why

`conversation:typing` is the one client-to-server event a web page would have anything to say on,
and this app **receives it and never sends it**. Sending would mean a second request reaching the
socket that _this_ request opened: a module-level map keyed by stream id works in one process and
silently misses across pods, and a socket per keystroke is a connection per debounce. An indicator
that works on one replica and not another is worse than none, because nothing says which you got.

### 3. Change of email address was added to `apps/api`

Feature map §1's "Email verification" row applies to an account that already has an address, and
neither P10 (a first address at registration) nor P12 (an address attached to a phone account) built
that case. The address is a **recovery credential** — whoever receives mail at it can reset the
password — so the flow is guarded like an account handover: the password is re-entered, nothing is
written until the new address is proved reachable, the address is sealed onto the token row rather
than taken again at confirm time, the old address is warned through `account.security_alert`, and
confirming revokes every session.

Asking never says whether an address is taken. A taken one gets the same answer and no mail, because
the alternative turns a settings screen into an account-existence oracle for any address somebody
types — and this route needs one session rather than one guess per address.

`user_tokens` gained an encrypted payload under its own AAD plus a keyed blind index, behind three
CHECK constraints: the two columns move together, only `email_change` may carry one, and the claim
index covers live rows only.

### 4. The dating extension is generated, and says when it cannot be

`PROF-3` makes every field catalogue-driven, so `apps/web` contains no list of dating fields and no
idea what any of them means. `lib/profile-form.ts` turns a catalogue row into a control kind, a set
of choices and a cap; `GET /profile-fields` has already resolved the region rules.

Every seeded options list is **empty** and nothing seeds `catalog_items`, so on a fresh installation
only `birthdate`, `occupation`, `height` and `spotify_artists` are answerable and the rest render as
"no options catalogued yet". An empty `<select>` would be a control you can focus, cannot use and are
not told why. The field is not hidden — `PROF-3` gives the Super Admin the catalogue, and a screen
that silently omitted the fields they are expected to fill would make the console look broken.

### 5. `apps/web` moved to the strict a11y lint config

`packages/ui` has linted with `oxlint/a11y.json` — 35 explicit `jsx-a11y` rules at error — since
P04b; `apps/web` linted with `react.json`, which loads the plugin and applies only its default
category. This prompt builds a reorderable grid, a chat thread and several menus, and the acceptance
criterion is "axe passes". The switch found ten issues in this prompt's own code before any test ran.

### 6. Four emailed links now resolve, and two placeholders exist

`AUTH_LINK_PATHS` has emailed `/auth/verify-email/<token>` and `/auth/reset-password/<token>` since
P10 — a path segment, deliberately — and P28 built `/verify-email?token=`. `/account/restore` and
`/account/exports` had no page at all. See the defects below.

`/i/:eventId` and `/play/:gameId` are honest placeholders on the P29 pattern. `/i/` deliberately does
**not** read its token: it is single-use, and spending it to render a preview would leave the person
arriving at P53's form with a link that no longer works.

## Defects found in code this prompt consumes

1. **`user_sessions_revoked_reason_check` never learned `impersonation_ended`.** P13 added the value
   to `SESSION_REVOCATION_REASONS` and `ImpersonationService` writes it, but no migration widened the
   constraint — verified against the local database, which still allowed only P10's six. So
   `DELETE /me/impersonation` fails with a constraint violation on any real deployment, and the route
   is deliberately outside `@AdminOnly()` precisely so an operator can always get out. Unit tests use
   a fake repository, so nothing caught it.

2. **Every heading class in `apps/web` was inert.** `text-heading-lg`, `text-heading-md` and
   `text-heading-sm` are not utilities — the preset emits typography as `@utility type-*` — so 49
   class names across 30 files had been doing nothing since P28 wrote the first. Tailwind emits
   nothing for a class it does not recognise and fails no build. `packages/ui` has had a test that
   asks since P04b, which is why the mistake was never possible there; `apps/web` now has one too.

3. **The emailed auth links 404.** See decision 6. `/account/restore` is the sharpest case: the
   deletion email says "changed your mind?" and the button led nowhere, which made `AUTH-6`'s 28-day
   window a promise the product could not keep.

4. **`ConversationService.inbox` returned `participants: []` on every row** while `view()` populated
   them. The field is on the wire, every client reads it, and it was always empty — so a message list
   could not name a single person in it. Fixed with a batched `participantsOfEach`, the same shape
   `participantStates` beside it already uses: one query for the page rather than one per row.

5. **The BFF forwarded no geo headers**, so every geo-aware call from `apps/web` arrived with no
   country and the region rules **failed closed** — a `visibleOnlyIn` field hidden from everybody, and
   `opening_moves` (`requiredIn: ['CA']`) required everywhere.

Also: `i18n/request.ts` had cited a catalogue-parity test since P28 that did not exist, and the
universal-link claim list omitted `/play/*` while claiming `/games/*`, which nothing sends.

## Consequences

- **A brand-new account has no `profiles` row.** Registration creates none and the first write does,
  so `GET /profiles/:id` and `/me/profile/preview` answer 404 until then — and the name typed at
  registration lands in `users.display_name`, a different column from the profile's, which nothing
  copies across. The preview page says "nothing to preview yet"; a conversation with an un-set-up
  account says "Someone". PRD §12.
- **There is no `GET /me`**, so the account screen cannot show the address or number that are set
  today. Both forms work without it — a change is proved by a link to the new address, a reset is
  sent to whatever the account holds — and the screen says so rather than leaving a blank. PRD §12.
- **Resolving names is one request per person.** Conversations, friends, follows and blocks all carry
  ids, and there is no batch profile read. De-duplicated and concurrent, behind `"use cache"` where
  the data allows. The same gap P29 recorded for media and collection entries. PRD §12.
- **Enrolling a TOTP factor or a passkey is not built.** The state is visible and the devices are
  revocable — feature map §1's "Session & device administration" — and the enrolment screens, which
  need a QR code and a `navigator.credentials` round trip, are recorded rather than half-built.
- **`friends_enabled` ships off**, so a fresh installation's friends pages say "not available here"
  rather than showing an empty list to somebody who has friends. That is `FLAG-1` working.
