- [x] TASK-030 · 2026-09-11 · PROF-1, PROF-2, PROF-4, PROF-5, AUTH-3, AUTH-5, AUTH-6, AUTH-8, NOT-1, SOC-1 · 72 new files + 69 edited, listed below · all four acceptance criteria executed in a real browser; `pnpm lint typecheck build test` green (195 web unit tests, 3 803 api, 1 002 contracts, 278 ui, 309 ui-native, 60 config); 176 Playwright tests across Chromium and WebKit; 608 integration tests against real PostgreSQL/Redis/Cassandra/OpenSearch; the migration applied to the local database and both repaired constraints inspected in `psql`

  **Prompt:** P30 · **Commits:** `413f945` feat(api,contracts), `09f5685` fix(web) design tokens, `b9db1aa` feat(web,ui), `f023015` test(web,api), and this entry's own docs commit. · **Requirements:** `PROF-1` (profile, media library, location, language), `PROF-2` (dating extension), `PROF-4` (completion, preview), `PROF-5` (privacy, badges), `AUTH-3` (email, phone, password), `AUTH-5` (Date Mode), `AUTH-6` (deletion, restore, erasure, export), `AUTH-8` (activity trail), `NOT-1` (preferences, inbox), `SOC-1` (messaging, friends, follows, blocks) · **Design:** CLAUDE.md (Frontend), PDD §14 · Feature map §1, §2, §19, §32 · **ADR-037**

  **The four acceptance criteria, executed**

  1. **Playwright: edit profile → completion % updates.** `e2e/profile.spec.ts`. The number after a save is the **server's own** — `PATCH /me/profile` answers with the recomputed `completion` — so the test asserts it before, after, _and across a reload_, which only the server's copy survives. Also asserts that an incomplete profile never shows 100, because `computeProfileCompletion` floors rather than rounds.
  2. **DM round trip between two users.** `e2e/messaging.spec.ts`: two browser contexts, two real accounts, one real API, PostgreSQL and Cassandra. A sends, B reads and replies, A sees it. A separate test asserts **live** delivery over the SSE relay with no navigation, and two more assert the stream's transport — that it opens for a signed-in caller, and that a signed-out one gets a stream that closes rather than a 401 an `EventSource` would retry forever.
  3. **Deletion shows the 28-day restore banner.** `e2e/account.spec.ts`. The date is read back and checked for plausibility (20–40 days) rather than pinned at 28, because the window is `privacy.deletion_restore_window_days`; what is pinned is that it is weeks away, which is what a client-side computation gets wrong. Also: immediate erasure is offered only _after_ the deletion, the wrong password is refused against the field, and the device list carries no IP address in any form.
  4. **axe passes.** Six new pages joined `e2e/a11y.spec.ts`'s sweep and `csp.spec.ts`'s walk — the four emailed-link pages and the two placeholders, every one of which is reached by somebody following a link from outside the app.

  **Executed output**

  ```
  $ pnpm lint            Tasks: 10 successful, 10 total   (0 warnings, 0 errors)
  $ pnpm typecheck       Tasks: 13 successful, 13 total
  $ pnpm test            @jeiger/config     Tests   60 passed (60)
                         @jeiger/contracts  Tests 1002 passed (1002)
                         @jeiger/ui         Tests  278 passed (278)
                         @jeiger/ui-native  Tests  309 passed (309)
                         @jeiger/web        Tests  195 passed (195)
                         @jeiger/api        Tests 3803 passed | 1 skipped (3804)

  $ pnpm --filter @jeiger/web build          ✓ 40 routes
  $ pnpm --filter @jeiger/web test:bundle    Tests 7 passed (7)

  $ pnpm --filter @jeiger/web test:e2e       # chromium + webkit, real API + real Postgres
                         176 passed, 2 skipped (5.8m)

  $ pnpm --filter api test:integration
                         Test Files  29 passed (29)
                         Tests      608 passed | 6 skipped (614)
                         Duration   558.05s

  $ pnpm --filter api db:migrate
                         applied AddEmailChangeTokens1789002100000
  ```

  The 2 skipped Playwright tests and the 6 skipped integration tests are P29's and P26's, unchanged.

  **What was built**

  `apps/web` gains 25 routes: the profile editor with a keyboard-reorderable media library, the
  catalogue-generated dating form, profile privacy, preview-as-others, a public profile, six settings
  sections, the in-app inbox, a conversation list and a live thread, friends, nearby, following, two
  universal-link placeholders and the five pages the API's emailed links point at. Six Server Action
  modules carry every mutation, each following P28's four steps; `lib/profile-form.ts`, `lib/sse.ts`
  and six `server-only` readers carry the logic that is worth testing without a browser.

  **The change of email address (`AUTH-3`), added to `apps/api`**

  Neither P10 nor P12 built it: P10 attached a _first_ address, P12 attached one to a phone account.
  The address is a recovery credential, so the flow is guarded like an account handover — the password
  is re-entered, nothing is written until the new address is proved reachable, the address is sealed
  onto the token row rather than taken again at confirm time, the old address is warned, and
  confirming revokes every session. Asking never says whether an address is taken.

  `user_tokens` gained an encrypted payload under its own AAD plus a keyed blind index, behind three
  CHECK constraints. 13 unit tests and 11 integration tests, including two that assert the constraints
  directly and one that reads the raw `bytea` back to prove the address is not in it.

  **Five defects found in code this task consumes**

  1. **`user_sessions_revoked_reason_check` never learned P13's `impersonation_ended`.**
     `ImpersonationService` writes it and the constraint allowed only P10's six — verified against the
     local database — so `DELETE /me/impersonation` fails with a constraint violation on any real
     deployment. The route is deliberately outside `@AdminOnly()` so an operator can always get out of
     an impersonation, which is exactly the case that was broken. Unit tests use a fake repository.
  2. **Every heading class in `apps/web` was inert.** `text-heading-lg|md|sm` are not utilities —
     typography is `@utility type-*` — so 49 class names across 30 files had done nothing since P28.
     Tailwind emits nothing for an unknown class and fails no build. `packages/ui` has had a test that
     asks since P04b; `apps/web` now has one, plus a direct assertion that names this mistake.
  3. **The emailed auth links 404.** `AUTH_LINK_PATHS` emails `/auth/verify-email/<token>` and
     `/auth/reset-password/<token>` as path segments and P28 built query-parameter pages;
     `/account/restore` and `/account/exports` had no page at all, which made `AUTH-6`'s 28-day window
     a promise the deletion email could not keep.
  4. **`ConversationService.inbox` returned `participants: []` on every row** while `view()` populated
     them — the field is on the wire, every client reads it, and a message list could not name a
     single person in it. Fixed with a batched `participantsOfEach`.
  5. **The BFF forwarded no geo headers**, so every geo-aware call arrived with no country and the
     region rules failed closed: a `visibleOnlyIn` field hidden from everybody, and `opening_moves`
     required everywhere rather than in Canada.

  Also: `i18n/request.ts` cited a catalogue-parity test that did not exist since P28 (both catalogues
  are now at 756 keys with matching ICU arguments, enforced), and the universal-link claim list
  omitted `/play/*` while claiming `/games/*`, which nothing sends.

  **Files — 72 new**

  - API: `migrations/1789002100000-AddEmailChangeTokens.ts`,
    `modules/identity/account/email-change.service.ts`,
    `test/modules/identity/email-change.test.ts`.
  - UI: `components/{completion-meter,message-bubble,conversation-row,notification-row,person-row,
media-library-grid}.tsx`, `test/account-surfaces.test.tsx`.
  - Routes: `(consumer)/profile/{page,dating,privacy,preview}`, `(consumer)/u/[userId]`,
    `(consumer)/settings/{account,security,privacy,danger,notifications}`,
    `(consumer)/{notifications,messages,friends,friends/nearby,following}`,
    `(consumer)/{i/[eventId],play/[gameId]}`, `(consumer)/account/exports/[id]/[token]`,
    `(auth)/auth/{verify-email,reset-password}/[token]`, `(auth)/account/{restore,email}/[token]`.
  - BFF: `app/api/chat/stream/route.ts`.
  - Actions: `actions/{profile,account,security,notification,messaging,social}.actions.ts`.
  - Server seam (all `server-only`): `lib/server/{profile,account,notifications,messaging,social,
chat-relay}.ts`.
  - Pure helpers: `lib/{profile-form,sse,notification-families}.ts`.
  - Components: `profile/{profile-editor,dating-form,privacy-form,media-library}`,
    `settings/{account-identifiers,device-list,danger-zone,export-request,restore-account-form,
confirm-email-form}`, `notifications/{preference-grid,inbox-list}`,
    `messaging/{use-chat-stream,message-thread,conversation-actions,start-conversation}`,
    `social/people-list`.
  - Tests: `test/unit/{profile-form,sse,catalogues,design-tokens}.test.ts`,
    `e2e/{profile,messaging,account}.spec.ts`.
  - `docs/adr/ADR-037-consumer-account-surfaces.md`.

  **Files — 69 edited**

  `apps/api`: `identity.{module,constants}.ts`, `identity-notifications.service.ts`,
  `auth.controller.ts`, `account/me-account.controller.ts`, `dto/account.dto.ts`,
  `entities/user-{token,session}.entity.ts`, `crypto/pii-cipher.ts`,
  `tokens/single-use-token.service.ts`, `messaging/conversation.{service,store}.ts`,
  `notification/seed/account-copy.ts`, and eight test files.
  `packages/contracts`: `account-data.ts`, `notification-templates.ts` + two tests.
  `packages/ui`: `index.ts`.
  `apps/web`: `package.json` (deps + the a11y lint config), `messages/{en,es}.json`,
  `lib/{routes,server/api-client,server/bff}.ts`, `i18n/request.ts`,
  `.well-known/apple-app-site-association/route.ts`, `(consumer)/layout.tsx`,
  `(consumer)/settings/page.tsx`, `(consumer)/messages/[conversationId]/page.tsx`,
  `e2e/{a11y,csp}.spec.ts`, `e2e/support/fixtures.ts`, and the 30 files whose heading classes were
  renamed. `docs/JEIGER_PRD.md` (questions 128–134), `docs/adr/README.md`.

  **Known and accepted**

  - **A brand-new account has no `profiles` row and no profile name.** Registration creates neither,
    and the profile's `display_name` is a different column from the one registration writes. Every
    screen renders that honestly. PRD §12 question 128.
  - **There is no `GET /me`**, so the account screen cannot show the address or number that are set
    today — reading them would mean rotating a refresh token on every page view. PRD §12 question 129.
  - **Typing indicators are received and never sent**, because a stateless BFF cannot reach the socket
    a different request opened. PRD §12 question 130.
  - **Enrolling a TOTP factor or a passkey is not built**; the state is visible and devices are
    revocable. PRD §12 question 131.
  - **The three composite profile fields have no editor** — `prompts`, `photo_prompts` and
    `opening_moves` render as a line saying so, against catalogues that ship empty. PRD §12 question 132.
  - **Names are one request per person** across conversations, friends, follows and blocks: no batch
    profile read exists. De-duplicated and concurrent. PRD §12 question 134.
  - **`friends_enabled` ships off**, so the friends pages say "not available here" rather than showing
    an empty list to somebody who has friends. `FLAG-1` working.
  - **`apps/web` now lints with `oxlint/a11y.json`**, the config `packages/ui` has used since P04b. It
    found ten issues in this prompt's own code before any test ran.
  - **The palette contrast defect is unchanged** and still `test.fail()`. P28's; PRD §12.
  - **The coverage floor is still failing and was before this task.** P25 recorded it; P26–P29 did not
    re-measure and this task did not either. Restoring the gate is P35's.
  - **114 files elsewhere in the repo are not Prettier-clean**, unchanged since P28 — only the files
    each task touches are formatted.
  - Local Node is v22.20.0 against the pinned 24.20.0; `pnpm install` warns and succeeds. Unchanged
    since TASK-001.
