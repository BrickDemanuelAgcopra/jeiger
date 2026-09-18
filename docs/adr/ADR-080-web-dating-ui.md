# ADR-080 — The web dating UI

**Status** Accepted · 2026-09-18 · P72 · TASK-072
**References** PRD DATE-1…DATE-7 · SOC-2 · VER-1 · Feature map §15, §19 (chat extras), §30 (verification) ·
PRD §12 q406, q421–q427, q431–q438 · ADR-035 (web app) · ADR-073 (candidates) · ADR-074 (swipes) · ADR-075
(matches) · ADR-076 (wallet) · ADR-077 (Suggest a Date, Share Date) · ADR-078 (verification, Travel) · ADR-079
(chat extras, Snooze, Incognito)

## Context

P65–P71 built the dating API and left its web surface to P72: a deck, Discover, Liked You, matches with their
timers, filters with upgrade prompts, the wallet spends, the chat extras and Review Before You Send, Suggest a
Date and Share Date, verification, Travel, Snooze and Incognito, and "a safety centre". Every one of these is
a decision the API makes under a lock — whether a like may be sent, who writes first, whether Backtrack has
anything to undo — and most are gated by `can()`.

## Decisions

### 1. Every control is the API's answer, drawn

`lib/server/dating.ts` reads each route and **parses it with the contracts wire schema**; a shape it does not
recognise is thrown as a named route. A read answers `T`, `null` (400/404: the section is missing) or a
`Refused` carrying the pipeline's step (403/409/503). A page draws `mode` as "turn Date Mode on" and any other
step as `UpgradeNotice`, worded by the step and never by a plan (a denial's `upgradePath` is a plan id, and the
consumer plan screen is TASK-094's). The decisions themselves arrive on the wire (`DatingMatch.firstMove`,
`.chat`, `.extend`, `.rematch`; `DatingSwipeStatus.backtrack`; `DatingFiltersView.access`); the web's only
logic is which sentence says them (`lib/dating-view.ts`, tested against the contracts enums).

### 2. Buttons, not gestures; outcomes live in the layout

A like and a pass are submit buttons that a keyboard, a screen reader and Playwright press alike; the phone's
gesture deck is TASK-073's. A swipe revalidates `/dating` and the API excludes the person just swiped, so the
deck holds no state the server does not. "It's a match" is published to `DatingOutcomeProvider` in the dating
layout, because the card that caused it is unmounted by the re-render.

### 3. The match chat shows the match's decision

A `match` conversation's `subjectId` is its match; the thread reads `GET /me/dating/matches/:id` and shows who
moves first, the countdown, Away status and the other person's Opening Moves, and — when `chat.writable` is
false — the lock sentence with the composer disabled, rather than a composer that would answer 403.

### 4. Extras send ids and keys through the one send action

The GIF picker, Question Game and voice recorder each end in a `SendMessageExtra` sent by `sendMessage`
(parsed with the contracts schema; a smuggled URL is refused). A voice note is recorded with `MediaRecorder`,
uploaded as `purpose: 'voice'` media owned by the conversation, and played from its signed URL fetched on
demand. A `review_warn` offers "send anyway", which resends **the same attempt** (words and `clientToken`) with
`reviewAcknowledged`; the three sentences are `reviewRefusalMessage`'s. GIFs are `<img>` from `*.giphy.com`
(the one CSP addition, `img-src` only) with the still frame under reduced motion and GIPHY's attribution.

### 5. Per-person flags are read with the session

Each extra and Suggest a Date is offered only when its flag resolves on **for this person**: `myFlagsOf()`
asks `/flags/evaluate` with the session and edge headers once per request. The anonymous, cached evaluation
would resolve a country-targeted or beta flag off (q437).

### 6. Share Date shows its link once; the safety centre adds nothing

The Share Date panel (a confirmed Date Event, either dater) shows the URL from the create's answer only; the
live share is listed without it afterwards. The safety centre (q431) explains and links the tools above.

## Consequences

- The acceptance journey (`e2e/dating.spec.ts`) waits for the match for up to eight minutes locally: the event
  bus's shared connection delays `dating.swiped` by minutes (q432, a pre-existing infra property now measured).
- Inbox previews of extras wait for the conversation list to carry a last message (q434); organizer
  verification's screen moves to TASK-094 (q436).
