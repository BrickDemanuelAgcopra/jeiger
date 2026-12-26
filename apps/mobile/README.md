# `apps/mobile` — JEIGER for iOS and Android

The consumer app: Expo SDK 57, Expo Router, TypeScript strict, Hermes. Screens are composed from
[`packages/ui-native`](../../packages/ui-native); every request and response is validated against
[`packages/contracts`](../../packages/contracts), the same schemas `apps/api` enforces.

Built by **P34 · TASK-034** (PRD `HOME-*`, `BIZ-5`/`BIZ-6`, `SRCH-1`, `PROF-*`, `COL-1`, `REV-1`,
`SOC-1`, `INB-1`, `NOT-1`, `AUTH-1`/`-2`/`-4`/`-5`/`-6`/`-8`; PDD §2).

---

## Scripts

| Command          | What it does                                                                                                                                                                      |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm dev`       | `expo start` — Metro, with the dev client                                                                                                                                         |
| `pnpm build`     | `expo export` for both platforms → `dist/`. **This is the bundlability gate**: it runs the real Metro graph and Hermes, and it is what catches a dependency the SDK cannot bundle |
| `pnpm lint`      | oxlint (`--deny-warnings`), then `check-native-rules.mjs`, then `check-sdk-pins.mjs`                                                                                              |
| `pnpm typecheck` | `tsc --noEmit`                                                                                                                                                                    |
| `pnpm test`      | jest-expo — the logic the app is made of                                                                                                                                          |
| `pnpm test:e2e`  | Detox. **Android runs (P73) — see [Detox](#detox) below**; iOS is unrun                                                                                                           |
| `pnpm prebuild`  | `expo prebuild --no-install`, to inspect the generated `android/` and `ios/`                                                                                                      |

`pnpm doctor` runs `expo-doctor`, which is **not installed** (it is an `npx`-only tool, and this repo
pins its dependencies). Its one check that matters here — SDK version alignment — is a repo gate
instead: `check-sdk-pins.mjs`, run by `pnpm lint`. `npx expo install --check` is the built-in
equivalent and needs nothing added.

---

## The four rules this app is held to, and where each is enforced

CLAUDE.md's mobile constraints are not comments. Each one has something that fails the build.

| Rule                                                                 | Enforced by                                                                                                                                                                                                                                                                                                                                                |
| -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Tokens and PII only in `expo-secure-store`, never `AsyncStorage`** | `.oxlintrc.json` forbids importing `@react-native-async-storage/async-storage` or any `*async-storage*` path, and forbids the `localStorage` global. `check-native-rules.mjs` adds what an import rule cannot see: AsyncStorage reached by _name_, and the fact that `src/lib/session/secure-store.ts` is the **only** file allowed to import the keychain |
| **No plan or region conditionals in client code**                    | Gating is the `can()` decision from the API, rendered by `src/components/Gate.tsx` through `gateOutcome` from `@jeiger/contracts` — `allow` / `upgrade` / `hide`. No screen knows a plan name                                                                                                                                                              |
| **No colour, font or spacing literal**                               | `check-native-rules.mjs` rule 4, the same rule `packages/ui-native` holds itself to (ADR-012). React Native has no compile step over styles, so `'#E7733A'` is as valid to the runtime as a token                                                                                                                                                          |
| **Only `EXPO_PUBLIC_*` reaches the bundle**                          | `src/lib/env.ts` is the only file that may read `process.env` (`check-native-rules.mjs` rule 3) and it parses against `mobileEnvSchema`. A screen reading `process.env` directly gets `undefined` in a release build — Metro inlines only that prefix — which is the worst kind of failure, because it works in development                                |

---

## Versions are pinned to the SDK, not to the registry

**This is the one place where CLAUDE.md's "always install the latest stable" does not apply**, and
`check-sdk-pins.mjs` enforces the exception by comparing `package.json` — this app's _and_
`packages/ui-native`'s — against `expo/bundledNativeModules.json`, the SDK's own compatibility
matrix.

The rule is not cosmetic. Both of these were real:

- `react-native@0.87.1` was the registry's latest when this app was scaffolded; SDK 57 bundles
  `0.86.3`. `@expo/metro-config` requires `react-native/rn-get-polyfills`, which 0.86 ships and 0.87
  removed — so `expo export` died **after bundling 3,535 modules** with
  `Cannot find module '…/rn-get-polyfills'`.
- Worse, 0.87 replaced React Native's `AbortSignal` polyfill (`abort-controller@3.0.0`, which has the
  instance side and no statics at all) with a real implementation, and added `static timeout` /
  `static any` to its **types**. The API client's timeout was written as `AbortSignal.timeout(ms)` +
  `AbortSignal.any([...])`: correct, standard, type-checked — and
  `TypeError: AbortSignal.timeout is not a function` on the runtime that actually ships, on **every
  request**. `src/lib/api/http.ts` hand-rolls the deadline and says why; `test/http-deadline.test.ts`
  holds the regression and reproduces the exact `TypeError`.

A newer React Native here is not "slightly ahead". It is a set of type declarations describing a
different runtime. The pins move when Expo's do — on the SDK upgrade, and not before.

**Two known, deliberate deviations** (`npx expo install --check` reports them):

| Package      | Pinned   | SDK expects | Why                                                                                                                                                                                                                                                                                                                              |
| ------------ | -------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `jest`       | `30.5.1` | `~29.7.0`   | The monorepo's runner. `jest-expo@57.0.5` declares **no peer on `jest`**, so nothing conflicts; its own internals are `^29.2.1` and pnpm links them separately. 59 tests here and 309 in `packages/ui-native` pass, and no suite uses snapshots — `jest-snapshot` is the one jest-29 internal where a runner mismatch would show |
| `typescript` | `7.0.2`  | `~6.0.3`    | Repo-wide. `tsc --noEmit` is clean                                                                                                                                                                                                                                                                                               |

Downgrading either would split the toolchain across the workspace for a tool that does not ship in
the app. Recorded under PRD §12.

---

## Deep links

The Expo Router file tree **is** the deep-link space: `app/biz/[slug]/index.tsx` is
`jeiger://biz/nori-ramen` and `https://jeiger.com/biz/nori-ramen`.

- **Scheme:** `jeiger://` (`app.config.ts`, `scheme`).
- **Universal links:** `https://jeiger.com/*` — iOS `associatedDomains: ['applinks:jeiger.com']`,
  Android `intentFilters` with `autoVerify: true`.
- **Resolution** goes through `src/lib/deep-links.ts`, which validates against
  `DeepLinkTemplateSchema` from `@jeiger/contracts` and returns `null` for anything else. An `https`
  link is accepted **only from our own origin**: without that check, a push carrying somebody else's
  URL would be routed as though it were ours. `..` is refused separately, because an allow-list
  cannot express traversal.

**A link a person shares is the `https` one.** `POST /profiles/:id/recommendations` answers both
surfaces (`url` and `appUrl`), and `RecommendPanel` hands the share sheet `url`: a `jeiger://` URL
arrives in a friend's messaging app as an unclickable string for everybody who has not installed the
app, which is most of the point of recommending a profile to one. `appUrl` therefore has no caller on
any surface — PRD §12 q686. The `jeiger://` form is what a **push payload** carries, which the server
builds and `pathFromDeepLink` resolves.

**Typed routes are not checked in CI.** `app.config.ts` sets `experiments: { typedRoutes: true }` and
`tsconfig.json` includes `.expo/types/**/*.ts`, but that file is written by the **dev server** and is
git-ignored — so `router.push('/nowhere')` is a compile error on a machine that has run
`expo start` and compiles on a clean checkout (probed at P87f; PRD §12 q687). After adding a route
file, run the dev server once before trusting `pnpm typecheck`.

Universal links do not work until the association files are hosted — `/.well-known/assetlinks.json`
(Android) and `/.well-known/apple-app-site-association` (iOS), both on `jeiger.com`, both needing the
real signing fingerprints. Neither exists yet; until they do, the Android `intentFilters` fall back
to the app chooser and iOS opens Safari. Recorded under PRD §12.

---

## Play — the Rock-Paper-Scissors arena (P63)

`app/play/[gameId].tsx` is where the **Play** link lands (`jeiger://play/{gameId}`,
`https://jeiger.com/play/{gameId}`, or a push's `data.deepLink`). A signed-out phone gets a sign-in that
returns through `next` (checked against the deep-link allow-list, `src/lib/return-path.ts`); a signed-in
stranger gets a sentence; a player gets the arena.

| Piece                             | Where                                                                               | Note                                                                                                                                                                            |
| --------------------------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The room (Colyseus SDK as a view) | `src/components/play/use-rps-room.ts`                                               | Joins with the API's room JWT on `client.http.authToken`, `?game=` on every request, re-joins a closed room with a fresh token                                                  |
| The projection and the pose       | `@jeiger/contracts` `rps-projection.ts`                                             | `toViewState`, `poseFor`, `chooseRenderMode` — shared with the web so both clients show one game                                                                                |
| The 3D arena                      | `src/components/play/FaceOff.tsx`, `RpsArena3D.tsx`, `assets/arena/arena-page.json` | The website's arena in an offline web view, built by `pnpm --filter @jeiger/web build:phone-arena`; hidden from the accessibility tree, with the native `RpsPickPanel` under it |
| The 2D arena                      | `@jeiger/ui-native` `RpsArena2D`                                                    | Drawn for `rps.render_mode = '2d'`, reduced motion, an arena that will not draw, or the viewer's remembered choice                                                              |
| The moves                         | `src/lib/api/games.ts`                                                              | `POST /games/:id/commit` carries the hash only; `/reveal` the pick and nonce — the phone holds the session, so no BFF                                                           |
| The commitment                    | `src/lib/game/commitment.ts`                                                        | `expo-crypto` SHA-256, proved byte for byte against `@jeiger/contracts/crypto` in `test/commitment.test.ts`                                                                     |
| The sealed pick                   | `src/lib/game/nonce-store.ts` → `session/secure-store.ts`                           | Memory first, the keychain as the mirror, one entry per game and cycle, removed once revealed                                                                                   |
| Haptics and sound                 | `src/lib/game/feedback.ts`, `assets/sounds/*.wav`                                   | Assets rendered by `scripts/synthesise-sounds.mjs` from the web's cue table; `test/sounds.test.ts` compares bytes                                                               |

**One build fact** is recorded where it bit: `metro.config.cjs` resolves `ws` (the Colyseus SDK's Node
fallback) to an empty module, because Metro applies no `browser` condition on a phone.

`e2e/play.test.ts` is the Detox journey: sign in, receive the challenge push (simulated on iOS with
`userNotification`; on Android the URL the tap resolves to), open Play, join the room, commit a pick — and
the database is checked for a 64-hex commit and no reveal. Written, not yet run (see [Detox](#detox)).

---

## Dating (P73)

The phone's half of feature map §15 (`DATE-1`…`DATE-7`, `SOC-2`, `VER-1`), parity with the web's P72.
The route tree is the web's — `/dating`, `/dating/discover`, `/dating/liked-you`, `/dating/matches`,
`/dating/filters`, `/dating/settings`, `/dating/safety`, `/settings/verification` — because the push
templates deep-link into it (`LIKED_YOU_DEEP_LINK`, `VERIFICATION_DEEP_LINK`, `/messages/{id}`) and one
stored path must open the same screen on both surfaces.

| Piece                            | Where                                                                                                 | Note                                                                                                                                                                            |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Reads and writes                 | `src/lib/api/dating.ts` (+ `verification`, `media`, `chat-extras`, `share-date`, `location`, `flags`) | Every answer parsed with its contracts schema; a read is `T`, `null` (404/400) or a `Refused` keeping `can()`'s step; `refusalOf` gives a write's step and a quota's `resetsAt` |
| What a match's state _says_      | `@jeiger/contracts` `dating-presentation.ts`                                                          | `firstMoveKey`, `timerRunning`, `minutesLeft`, `creditsOf`, `isPipelineStep` — moved from the web so the two clients cannot say different things about one match                |
| The sentences                    | `src/lib/dating/copy.ts`                                                                              | Total `Record`s over the contracts enums; the upgrade notice words the **step**, never a plan                                                                                   |
| The gesture deck                 | `src/components/dating/SwipeCard.tsx`, `src/lib/dating/swipe-gesture.ts`                              | A pan (gesture-handler + reanimated); `swipeIntent` decides like / pass / spring back and is swept for symmetry. The Pass and Like buttons send the same action                 |
| Outcomes that outlive their card | `src/components/dating/outcome.tsx`                                                                   | "It's a match" lives in the dating layout, which a re-read does not remount                                                                                                     |
| Push-driven refresh              | `src/lib/push/handlers.ts` (`watchForegroundNotifications`), `src/lib/dating/refresh.ts`              | A foreground push whose `deepLink` is a dating path makes every mounted dating screen re-read (`useDatingRead`); the push carries no state                                      |
| The match chat                   | `app/messages/[conversationId].tsx`, `src/components/messaging/*`                                     | Match panel and lock sentence (no composer that would 403); GIF, Question Game and AAC voice notes behind their flags; "Send anyway" resends the same words and token           |
| Camera selfie                    | `app/settings/verification.tsx`                                                                       | An in-app `CameraView` (front, no EXIF), uploaded as `verification` media, then `POST /me/verification/photo`; ID opens the provider's page                                     |
| Share Date                       | `src/components/events/ShareDatePanel.tsx`                                                            | The link goes straight to the OS share sheet (`Share.share`): it is returned once and never kept                                                                                |
| The GPS fix                      | `src/lib/dating/location-report.ts`                                                                   | One fix per app session, on opening the deck, with permission — spoof detection only (PRD §12 q418, q439)                                                                       |
| Buying more                      | `BuyMore` in `src/components/dating/parts.tsx`                                                        | The store's packs for that kind at the store's price (P78, `lib/billing`); a sentence when there is no store to buy from                                                        |

**Permissions** are asked when the feature is used (the selfie, a voice note, the deck's fix), never at
launch. In `app.config.ts` the `expo-audio` plugin is listed **before** `expo-camera`: the camera's
`microphonePermission: false` deletes `NSMicrophoneUsageDescription`, and in the other order the voice
note's string never reached the resolved Info.plist.

**The account id after a cold start.** A cold start restores the tokens without a `user`, so
`src/lib/session/me.ts` falls back to `GET /me/profile` — without it the chat could not tell whose
bubbles are whose after a relaunch.

`e2e/dating.test.ts` is the acceptance journey: Alice likes Ben through the API, Ben swipes her card right
on the device, sees "It's a match", finds the chat locked until Alice writes (API), replies, and still sees
the reply after a cold start on the chat's deep link.

---

## Talk and broadcasts (P88g)

The phone's half of feature map §19's Talk forum and §32's organizer broadcasts (`SOC-4`, `NOT-1`),
parity with the web's P88d and P88e. The paths are the web's — `/talk`, `/talk/new`, `/talk/:threadId`,
`/broadcasts/:id` — so a universal link to a filtered web board and a broadcast's push both open the
same screen here. The phone only **receives** broadcasts: §32 names no phone composer.

| Piece                      | Where                                                                     | Note                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Reads and writes           | `src/lib/api/forum.ts`, `src/lib/api/broadcasts.ts`                       | Every answer parsed with its contracts schema; a 404 is `null` and anything else throws. The forum's reads are public and still send the session, because each post's `can*` is per viewer                   |
| What stands in for a form  | `forumComposerState`, `forumReplyBox` in `@jeiger/contracts`              | Asked of `GET /forum/rules` **for the city** — the board's filter, the composer's choice, or the thread's own city. Each answer is a sentence; a signed-out reader gets Sign in only where the board is open |
| Shared with the web        | `forumCategoryOptions`, `forumReportNoteRequired`, `broadcastSubjectPath` | Moved to contracts at P88g; the web re-exports them under its old names                                                                                                                                      |
| The sentences              | `src/lib/forum-copy.ts`                                                   | The web's English; `forumProblemOf` reads a refusal through `forumRefusalOf` and binds both kinds of field error                                                                                             |
| Edit, withdraw, report     | `src/components/forum/PostActions.tsx`                                    | Drawn only where the post says `canEdit`, `canDelete` or `canReport`; each form is a sheet that stays open on a refusal, so nothing typed is lost                                                            |
| Route parameters           | `src/lib/forum-routes.ts`                                                 | `?city=&category=&sort=`; a value that is not an id or a known order is ignored                                                                                                                              |
| The broadcast a push opens | `app/broadcasts/[broadcastId].tsx`                                        | The file **is** `BROADCAST_DEEP_LINK_TEMPLATE`'s destination (a test holds it there). The sender is the name the API sent — "JEIGER Community" for an official event                                         |

**Official events** (P88f, q703) read "Official event" and "Run by JEIGER Community" on the event screen,
and draw no Boost: `organizerUserId` is whichever staff member created the event, and the API refuses to let
them pay for the platform's event (q701).

`e2e/talk.test.ts` is the acceptance run: a broadcast's deep link opens and counts as opened (checked in
`organizer_broadcast_recipients`); Pat replies on the city's board, reports a reply to Trust & Safety,
withdraws their own reply (deleted from `forum_replies`), starts a thread, and meets the daily allowance on
the second with the fields kept. It needs **`api-worker`** running, because the broadcast's fan-out writes the
recipient row, and the staging seed's Toronto and "Coffee Shops".

---

## Gifts and wishlist gifting (P94d)

| Screen              | Path                                                     | What it decides                                                              |
| ------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| Gifts sent to you   | `app/gifts/received/index.tsx` (`/gifts` redirects here) | Nothing: each row opens the gift, where "Show code" issues one               |
| Gifts you sent      | `app/gifts/sent.tsx` (the seeded copy's `/gifts/sent`)   | Cancel and refund, only where the API says `cancellable`, confirmed first    |
| A shared collection | `app/c/[shareSlug].tsx` (the share link's path)          | Read only; items read **by slug** — an unlisted list is not readable by id   |
| Collection rows     | `src/components/collections/CollectionItems.tsx`         | "Gift this" where `wishlistRowGiftable` (contracts) and `gift.send` allow it |

The card step stays in the browser (PRD §12 q474, q688): "Gift this" opens the web checkout with the list
and the row (`giftCheckoutPath`, the helper the web's own wishlist rows use), and nothing about a card is
drawn here. The checkout does not come back to the app on its own (q847); Gifts you sent re-reads on focus.
`e2e/gifts.test.ts` is the acceptance run; the gifts are planted as a paid checkout leaves them, because
there are no Stripe test keys (q476).

## Reserve and Join Waitlist (P94e)

| Screen             | Path                                                   | What it decides                                                                         |
| ------------------ | ------------------------------------------------------ | --------------------------------------------------------------------------------------- |
| Listing buttons    | `app/biz/[slug]/index.tsx`                             | Reserve / Join Waitlist where `resolveBusinessActions` says (the attributes, q542)      |
| Reserve            | `app/biz/[slug]/reserve.tsx` (`?hold=`, `?link=`)      | Nothing: days are `reservationDates`, times the API's, a card only if `cardRequiredFor` |
| Join Waitlist      | `app/biz/[slug]/waitlist.tsx`                          | Nothing: the summary and the form; a number is optional                                 |
| My bookings        | `app/reservations/index.tsx` and `[reservationId].tsx` | Change / Cancel from `guestReservationActionsFor`; cancel confirmed first               |
| My place in line   | `app/waitlist/[partyId].tsx` (the seeded push path)    | Polls every 20 s while in line, stops once not (q540)                                   |
| Texted status link | `app/waitlist/status.tsx`                              | Sends **no session**; every refusal is one sentence                                     |
| Booking link       | `app/book/[code].tsx`                                  | Resolves the code and replaces itself with Reserve                                      |

The phone claims every path on its host, so `/waitlist/status` and `/book/:code` need screens of their own:
without them a texted link opened the party screen with `status` as an id, and a booking link opened "not
found". `groupSlotsByPeriod` and `reservationDates` were made Hermes-safe for this (no `toSorted`, no
`formatToParts`), and a contracts test runs both with those methods taken away. `e2e/restaurant.test.ts` is the
acceptance run; a real texted link cannot be (only its hash is stored), so its session-less calls are
`test/p94e-restaurant-api.test.ts`'s.

## Request a Quote and appointments (P94f)

| Screen          | Path                                                            | What it decides                                                                  |
| --------------- | --------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| Listing buttons | `app/biz/[slug]/index.tsx`                                      | Request Quote / Book where `resolveBusinessActions` says (`raq`, `appointments`) |
| Request a quote | `app/biz/[slug]/quote.tsx`                                      | Nothing: start a request for the business, or send one already written           |
| New request     | `app/projects/new.tsx` (`?business=`, `?category=`)             | Nothing: the body is `serviceProjectWriteOf`, the questions the category's       |
| A request       | `app/projects/[projectId]/index.tsx` (the email's path), `edit` | Panels from `serviceProjectActions`, Hire from `canHireServiceLead`              |
| Book            | `app/biz/[slug]/book.tsx` (`?lead=`)                            | Nothing: the slots are the API's, by the business's day; `slot_refused` re-reads |
| Appointments    | `app/appointments/index.tsx` and `[appointmentId].tsx`          | Cancel from `canCancelAppointment`, confirmed first                              |

**Uploads go through `expo-file-system`'s `File`.** Expo SDK 57's global `fetch` cannot encode React Native's
`{ uri, name, type }` file part (`Unsupported FormDataPart implementation`, shown as "Could not reach JEIGER"),
so `uploadForm` appends a `File` for the URI. No phone upload had worked on a device before this (PRD §12
q849); a Jest test on Node's `FormData` cannot see it, which is why the photo is part of `e2e/services.test.ts`.
A job photo is taken with the camera; a library picker would be a new native module.

## Q&A, the AI answer and voice search (P94g)

| Screen        | Path                                                       | What it decides                                                                 |
| ------------- | ---------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Listing       | `app/biz/[slug]/index.tsx`                                 | Nothing: Questions & answers is on every listing; the tab says if there is none |
| Q&A tab       | `app/biz/[slug]/qa/index.tsx` (`?sort=`)                   | Controls from `qaQuestionControls`/`qaAnswerControls`; every write re-reads     |
| One question  | `app/biz/[slug]/qa/[questionId].tsx` (the push's path)     | The same card with every answer; no composer when the rules cannot be read      |
| The AI answer | `src/components/qa/QaAiPanel.tsx` (on the Q&A tab)         | Nothing: asked on a press, never on open; `available: false` is one sentence    |
| Voice search  | `src/components/search/VoiceSearchButton.tsx` (Search tab) | Nothing: `searchFromVoice` applies the interpretation, the reader's filters win |

**A recording is deleted as soon as its request is over**, whatever the API answered; the API keeps none
either. The microphone string names both uses (voice notes and voice search). `business_qa` off (503) and a
hidden listing (404) are the same sentence. `e2e/qa.test.ts` proves the upload reaches the API by the **503**
the phone words when no speech provider is configured — a refused format would be 415 and a request refused
before it left the phone would read as "could not be sent" (q849).

## CMS, legal consent and ad slots (P94h)

`CMS-1`, `ADS-1`, `ADS-2`. What to draw is the contracts' (`cms-presentation.ts`: `cmsBandLayout`,
`isSafeCmsPath`, `legalDocumentsToAccept`, `adSlotOutcome`); the words are `src/lib/cms-copy.ts`.

| Piece        | Where                                                                 | Rule                                                                                         |
| ------------ | --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| The platform | `src/lib/platform.ts`                                                 | `ios`/`android` on the masonry, search, `/ads/serve`, a click, the menu and announcements    |
| Ad slots     | `src/components/ads/AdSlot.tsx`                                       | Event, group and listing screens; any failure is an empty slot; Remove ads → `/plans` (q852) |
| Clicks       | `src/lib/api/ads.ts` `reportAdClick`                                  | Fire and forget from the slot, search and the masonry; never a missing or malformed id       |
| Home         | `src/components/cms/{FeedBands,AnnouncementBanners,LegalConsent}.tsx` | Position-0 bands; dismissals in the keychain preference store; consent blocks nothing        |
| Pages, legal | `app/p/[slug].tsx`, `app/legal/[kind]/…`                              | Public; a 404 is "not published", anything else a retry; links through `openCmsLink`         |
| Menu         | `src/components/cms/CmsMenu.tsx` (Profile tab)                        | The `mobile` menu the API decided for this viewer; nothing while unpublished                 |

The phone asks the CMS for no language (q853). `e2e/cms-and-ads.test.ts` checks the acceptance row
(`platform = 'android'`), a platform-targeted menu item, the click marker in Redis and the ad-free note.

## Plans, wallet, support and organizer verification (P94i)

`/plans` is the plan screen every upgrade prompt opens (`plansPath`; Settings ▸ Plans & purchases, an ad
slot's Remove ads, the dating notice's See plans) and replaces P78's Purchases screen (`/settings/purchases`
redirects). `GET /plans` names the plans; the **store** prices them; each card's control is
`storePlanControlOf` in contracts — with any subscription live no card offers a purchase (q855). Settings
gains **Wallet** (balances, allowance, lots, history and the store's packs; re-read after a purchase settles)
and **Help and support** (`myFlagsOf(['support_requests'])` decides the form, the list is always drawn);
Verification links **Organizer verification**, whose documents are photographed and uploaded as the account's
`verification` media. Contracts rules the phone reaches must not use `toSorted` and its siblings — Hermes has
none (q856). `e2e/plans-and-settings.test.ts` checks the stored `support_requests` and `verifications` rows.

## Store billing (P78)

`PAY-1`'s mobile half (ADR-086). The phone sends only what the store handed it — the StoreKit 2 signed
transaction, or Play's product id and purchase token — and `POST /me/store/purchases` decides what it bought.

| Piece       | Where                                                 | Rule                                                                                                                                                                                       |
| ----------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The store   | `src/lib/billing/store-adapter.ts`                    | `expo-iap`, **imported inside a `try`**: no native module (Expo Go, Jest) or no connection is "no store", never a crash of every route (P73)                                               |
| One session | `src/lib/billing/store-session.ts`                    | One connection and one purchase listener per **signed-in account** (it holds that account's `app_account_token`); a new account closes the old first                                       |
| The order   | `src/lib/billing/purchase-flow.ts`                    | Server first, `finishTransaction` second; a pending purchase is never finished; a refused one is left for the store to replay                                                              |
| Pure rules  | `src/lib/billing/store-logic.ts`                      | Wire shape, the idempotency key (store + state + transaction id), only store-priced products shown, the Play base-plan offer token, `subs` vs `in-app` (a lifetime plan is one-time, q854) |
| Screens     | `app/plans.tsx`, `app/settings/wallet.tsx`, `BuyMore` | The store's localised price only; a card's control is `storePlanControlOf` (contracts); a store subscription's control is the store's manage page (the API refuses `managed_by_store`)     |

A real purchase needs App Store Connect / Play Console products and sandbox testers (IMPLEMENTATION_PLAN §5);
`e2e/purchases.test.ts` proves the build boots with the native module and a deployment with no store
configured reads as a sentence.

## Certificate pinning

`plugins/with-tls-pinning.js` is a local config plugin. It writes iOS
`NSAppTransportSecurity.NSPinnedDomains` (`NSPinnedLeafIdentities`, SPKI SHA-256) and Android
`res/xml/network_security_config.xml` with a `<pin-set>`, plus the manifest attribute.

```bash
JEIGER_PROFILE=staging JEIGER_TLS_PINS="<spki-1>,<spki-2>" npx expo config --type introspect
```

- **Pins come from `JEIGER_TLS_PINS`** at build time — never committed. EAS supplies it as a build
  secret.
- **Staging and production only.** A development build talks to `http://localhost` over a Metro
  tunnel with no certificate to pin; pinning there makes the app unable to load at all, which is how
  pinning gets switched off wholesale and never switched back on.
- **The plugin refuses fewer than two pins, and refuses a duplicate.** One pin is an app that bricks
  itself on the next certificate rotation: every handshake fails, and the fix is a store release that
  takes days to reach users. A duplicate satisfies a count and is not a backup.
- **Both pins are leaf keys: the server's current key and the next one, generated ahead of the
  rotation.** iOS matches `NSPinnedLeafIdentities` against the leaf certificate only, so a CA digest
  as the "backup" would satisfy Android and never iOS (TASK-109a2; until then the plugin wrote these
  leaf digests under `NSPinnedCAIdentities`, which matches CAs only).
- **No `expiration`.** Android stops enforcing an expired pin-set — its own escape hatch against
  bricking, and also a security control that silently lapses. The backup pin is the answer used
  instead.
- **`cleartextTrafficPermitted="false"`** on the same host: a pinned build that still accepted plain
  HTTP has pinned nothing, because a downgrade skips TLS entirely.

Getting the SPKI digest for a host:

```bash
openssl s_client -connect api.jeiger.com:443 -servername api.jeiger.com < /dev/null \
  | openssl x509 -pubkey -noout \
  | openssl pkey -pubin -outform der \
  | openssl dgst -sha256 -binary | openssl enc -base64
```

That digest is the **leaf** key, and the pins are leaf pins (`NSPinnedLeafIdentities` on iOS, which
matches the leaf only; Android's `<pin-set>` matches any certificate in the chain). A reissue does not
brick the app, because the key does not change on renewal: every ingress certificate carries
`cert-manager.io/private-key-rotation-policy: Never` (`infra/helm/jeiger/templates/ingress.yaml`,
TASK-109a3). cert-manager >= v1.18 — the cluster runs v1.21.2 — otherwise generates a new key at
every renewal, roughly every 60 days. A key change is a planned event, below.

### The next key: generate, store, swap

The second pin is the key the certificate will move to next. It exists before any build that pins it.

1. **Generate it** on a trusted machine, never in the cluster, matching the spec the ingress states
   (RSA 2048). With `Never`, a key in the Secret that does not match the spec is replaced by
   cert-manager, which would be a surprise rotation:

   ```bash
   openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out jeiger-next.key
   openssl rsa -in jeiger-next.key -traditional -out jeiger-next.pkcs1.key   # cert-manager's PKCS#1
   openssl pkey -in jeiger-next.key -pubout -outform der | openssl dgst -sha256 -binary | openssl enc -base64
   ```

2. **Store it** offline in the owner's secret store (not git, not EAS, not the cluster). The digest
   from step 1 is public: it becomes the second value of `JEIGER_TLS_PINS`, after the live key's.
3. **Build** only with both pins, and before each store build check the first still matches the live
   host (the `s_client` command above) and the second matches the stored key.
4. **Swap** (owner; the prod operator has no cluster write) only once builds carrying the next pin have
   reached users, and **on staging first**:
   - put the PKCS#1 key into the certificate's Secret as `tls.key` (the Secret named in the
     ingress's `spec.tls[].secretName`) and trigger a reissue (`cmctl renew <certificate>`);
     cert-manager reuses the stored key under `Never`;
   - confirm the served leaf's digest (the `s_client` command) equals the stored key's — a cluster
     read the prod operator can do;
   - generate the following next key (step 1), ship a build with the new pair, and only then drop
     the old pin.
   - **Not yet rehearsed.** cert-manager's documentation says `Never` reuses the existing key on each
     issuance. That it picks up a key written into the Secret by hand, and which encoding it accepts,
     has not been tried: do the first swap on staging and record what it did here before relying on
     it for prod (TASK-109a3).

5. **On a suspected key compromise** the swap is the same, done at once: the backup pin is what lets
   the apps already installed keep working while the compromised key is retired.

---

## EAS build profiles

`eas.json` has three, each supplying its own `EXPO_PUBLIC_*` values and `JEIGER_PROFILE`:

| Profile       | Distribution | Android         | Notes                                    |
| ------------- | ------------ | --------------- | ---------------------------------------- |
| `development` | internal     | APK, dev client | `http://localhost:3001`; **no pinning**  |
| `staging`     | internal     | app bundle      | `autoIncrement`; needs `JEIGER_TLS_PINS` |
| `production`  | store        | app bundle      | `autoIncrement`; needs `JEIGER_TLS_PINS` |

`requireCommit: true` and `appVersionSource: 'remote'` — the build number comes from EAS, not from a
file two branches can disagree about.

R8/ProGuard is on for release builds via `expo-build-properties`
(`enableMinifyInReleaseBuilds`, `enableShrinkResourcesInReleaseBuilds`) with `extraProguardRules`
keeping the JSI, TurboModule and Expo-module entry points that are reached reflectively and would
otherwise be stripped.

### A white-label brand's build (P107h)

A brand's app is this app built with **`EXPO_PUBLIC_BRAND`** set to the brand's slug in the profile's
`env` (or the shell) — nothing else differs. Every API call then carries `x-jeiger-brand: <slug>`
(`src/lib/api/http.ts`' `storefrontHeaders`, also sent by `src/lib/can.ts`), so the API answers as that
storefront: its settings and feature set, its prices, and only its own accounts (ADR-011 §2, ADR-170 §2 — a
core account is refused with "This account belongs to another storefront."). The look is read at launch
and on every return to the foreground from `GET /brand` (`src/lib/api/brand.ts`, `components/brand/Storefront.tsx`):
the site name, the logo from the CDN, the colours over both themes. While `white_label` is on, a brand that
is not open answers `400 unknown_brand` to every call; while it is off, the build is answered as the core. The store identity (bundle id, name, icon, scheme, universal links, push
credentials) is still JEIGER's — PRD §12 q1203.

`eas-cli` is **not** a dependency: it peers on TypeScript `^5` and this workspace is on 7, which
`strict-peer-dependencies=true` refuses. Run it with `npx eas-cli@latest build --profile staging`.

---

## What is **not** verified here

Stated plainly, because CLAUDE.md forbids marking a task done without executed proof — and these
have none.

### The EAS build

**Unrun.** It needs an Expo account and a cloud builder, or a local Android SDK and Xcode; none is
available in this environment. What _is_ executed:

- `expo export` for both platforms — the real Metro graph and Hermes bytecode. This is what fails
  first when a dependency is wrong, and it is what caught the `rn-get-polyfills` breakage.
- `expo config --type introspect` with `JEIGER_PROFILE=staging` — every config plugin applies, and
  the pinned domains, the network-security-config attribute and `usesCleartextTraffic: false` all
  appear in the resolved config.

Neither proves that Gradle and Xcode link the native side. Recorded under PRD §12.

### Detox

**Android runs (P73); iOS does not yet.** `e2e/dating.test.ts` — TASK-073's swipe → match → chat —
passed **3/3, three consecutive runs (~62 s each)** on an API 36 x86_64 emulator against api-core and
the local stores. The other suites (`journey`, `invitation`, `meetup-journey`, `play`) are wired to the
same infrastructure but have **not been run**; P73 fixed three bugs they shared (a `feed-screen`
testID that exists nowhere — it is `home-screen`; a fixture `apiBase` that dropped `/api/v1`; a
database client that could not satisfy `sslmode=verify-full`), and they will meet their own.

What it took, and where each piece lives:

| Piece                                                                                        | Where                                                                                                                                                                                |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The instrumentation runner, `com.wix:detox` on the `androidTest` classpath, `DetoxTest.java` | `plugins/with-detox.js` — a local config plugin in place of `@config-plugins/detox` (published for `expo@^53`); idempotent, not applied to `production`; `test/detox-plugin.test.ts` |
| The AVD a machine has                                                                        | `DETOX_AVD` in `.detoxrc.cjs` (default `Pixel_7_API_35`)                                                                                                                             |
| LogBox's toast over the tab bar                                                              | `EXPO_PUBLIC_E2E=1` in the Metro that serves the run silences it (`app/_layout.tsx`)                                                                                                 |
| Fixtures reading the real environment                                                        | `e2e/jest.config.cjs` passes `preserveEnvVars` to `babel-preset-expo`                                                                                                                |
| Android permission sheets                                                                    | granted with `pm grant` between install and launch (`grantAndroidPermissions`)                                                                                                       |

**Running it on Windows**: `JEIGER_PROFILE=development npx expo prebuild --platform android --no-install --clean`;
`android/local.properties` needs `cmake.dir` pointing at an SDK CMake **3.31+** (its ninja 1.12 handles
pnpm's long paths; 3.22's ninja 1.10 fails with "build.ninja still dirty after 100 tries");
`cd android && ./gradlew assembleDebug assembleAndroidTest -DtestBuildType=debug -PreactNativeArchitectures=x86_64`;
`CI=1 EXPO_PUBLIC_E2E=1 npx expo start --port 8081`; `adb reverse` for 8081, 3001 and 9000; then
`DATABASE_URL=… REDIS_URL=… EXPO_PUBLIC_API_URL=http://localhost:3001 DETOX_AVD=<avd> npx detox test -c android.emu.debug e2e/dating.test.ts`.
An emulator booted from a snapshot came up without networking once; `-no-snapshot` fixed it.

**What the first run found** (PRD §12 q441): the app crashed at startup on Android, twice over —
`@colyseus/schema` needs `FinalizationRegistry` at module load (Hermes has none; polyfilled in
`src/lib/game/hermes-polyfills.ts`), and `@react-three/fiber/native` threw on evaluation (gone since
TASK-302: the arena is a web view). Expo Router evaluates every route at startup, so
either one took down every screen; `expo export` bundles and never executes, which is why neither showed.

**P87f: the emulator could not load a Metro bundle at all.** `okhttp
ProtocolException: Expected leading [0-9a-fA-F] character but was 0xd` in
`BundleDownloader.processMultipartResponse` — the JS never arrives and every screen is black, which
reads exactly like a product bug. `e2e/dating.test.ts`, green at P73/P75, fails 3/3 the same way, so
it is the environment. Writing RN's `debug_http_host` preference to `localhost:8081` (over the `adb
reverse` tunnel) fixes it for a hand-launched app — but Detox's session install wipes `shared_prefs`,
and `--reuse` skips the install only to break the instrumentation connection. `android.attached.debug`
(`DETOX_ADB_NAME`) exists so a run can attach to a hand-prepared device; it attaches, and the install
still wipes the preference. **A Detox run whose app loads from Metro is currently impossible on this
machine.**

**The way round it is a debug APK that carries its own bundle** (`plugins/with-detox.js`,
`-DdetoxEmbedBundle=true`, which empties the RN Gradle plugin's `debuggableVariants`). Build it with
the bundle-time values in the shell, since they are inlined then and not at launch:
`EXPO_PUBLIC_E2E=1 JEIGER_PROFILE=development ./gradlew :app:assembleDebug :app:assembleAndroidTest
-DtestBuildType=debug -DdetoxEmbedBundle=true -PreactNativeArchitectures=x86_64`. **Stop Metro** before
the run: with a packager answering on 8081 the debug app still tries to download from it, and with none
it loads the embedded bundle. Boot the AVD by hand (`-no-snapshot`), `adb reverse` 3001 and 9000 (no 8081),
then `DETOX_ADB_NAME=emulator-5554 npx detox test -c android.attached.debug <spec>`. An edit to app code
needs a rebuild (~5 min warm); an edit to a spec or a fixture does not. P87f ran `e2e/instant-match.test.ts`
6/6 and `e2e/dating.test.ts` this way.

**A brand build for `e2e/brand.test.ts`** (P107h): the same command with `EXPO_PUBLIC_BRAND=<slug>` in
the shell **and `:app:createBundleDebugJsAndAssets --rerun`** — Gradle does not track environment variables,
so without it the bundle task is `UP-TO-DATE` and the APK keeps whichever brand (or none) it was last built
with; `unzip -p app/build/outputs/apk/debug/app-debug.apk assets/index.android.bundle | grep -c <slug>`
says which. Run the spec with the same `EXPO_PUBLIC_BRAND` (it skips without one) and rebuild the core
APK the same way afterwards. P107h: `brand.test.ts` 3/3, and red 3/3 with `rawFetch` not sending the header.

**Still open**: iOS (no macOS here), whether a Detox `userNotification`'s custom keys arrive as
`content.data` (q358), and the root cause of the R3F evaluation failure.

### Push delivery

The device registers its native FCM/APNs token (`src/lib/push/register.ts` → `POST /me/devices`) and
the API's adapters are unit-tested through their transport port. **No push has been sent to a real
device**: FCM and APNs credentials are an operator prerequisite and are not provisioned.
`PushAdapter.isConfigured()` reads `FCM_PROJECT_ID` / `APNS_TEAM_ID`, so the channel stays honestly
dark until they are deployed, rather than dead-lettering every job.

### Map tiles

`SRCH-1`'s map renders results and bounds but has no tile layer — that needs a Maps API key, and the
choice of provider (Google, Apple, MapLibre) is an operator decision the docs do not make. Recorded
under PRD §12.
