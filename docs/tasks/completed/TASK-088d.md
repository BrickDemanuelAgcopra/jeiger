- [x] TASK-088d · 2026-09-25 · PRD NOT-1, SOC-4 · Feature map §32 ("Organizer broadcasts"), §10 ·
      ADR-112 (amendment) · **PRD §12 q704–q705 (new)** · **Acceptance — Playwright per surface.**

  **First: TASK-088d was split again** under the overflow rule. One line carried the broadcast
  surfaces, the Talk forum, two admin consoles and the phone across four apps. **088d** (this entry)
  is the broadcast surfaces on web and the dashboard. **088e** is the forum on web, **088f** the admin
  consoles (plus the web "Official" label, q703), and **088g** the phone. Each line carries the notes
  it inherits.

  **Built.**
  - **API, one narrow read:** `GET /broadcasts/rules` (`BroadcastService.rules`). It returns `open`
    (the flag for this caller), the configured title and body lengths (120 and 5,000, under wire
    ceilings of 300 and 20,000) and both throttle windows. It is not behind the flag, and it is
    declared before `:id`, which the route-order test asserts.
  - **Contracts** (`broadcasts.ts`):
    - `BroadcastRulesSchema` (`.strict()`);
    - `broadcastThrottleOf`, the 429's `details`;
    - `broadcastFieldErrorsOf`, which maps `details.fieldErrors` from `field` to `path`;
    - `broadcastWait`, rounded up, never negative;
    - `broadcastWaitUnits`, so no unit is worded when it is zero.
  - **`apps/web`:**
    - `/events/:id/broadcasts`, the event composer beside the queue and the door. It has the
      audience picker with each API preview count, a custom picker over the door list and the live
      queue (`eventPickablePeople`), the campaign list and its figures, and CSV downloads through
      `/api/broadcasts/export`.
    - `/broadcasts/:id`, the recipient's page and the notification's deep link. It is signed-in,
      `noindex`, and not-found for anybody else.
    - A Broadcasts button on the event page for editors of a kind that takes RSVPs.
    - `sendEventBroadcast`: the subject type is fixed, the key is per message, a 429 keeps its wait,
      a 422 binds its fields, and success redirects with `?sent=`.
  - **`apps/business`:**
    - `/g/:groupId/broadcasts`, with a nav node on `permission.group.broadcast`. It has every member
      plus a picker over the member directory, capped at 500 and saying so (q704), the campaigns,
      and the member CSV through `/api/broadcasts/export?groupId=`.
    - `sendGroupBroadcastAction`, behind `authoriseGroup`.
    - `ActionFailure.details` (the web app's P72 field).
  - Files: `packages/contracts/src/broadcasts.ts`;
    `apps/api/src/modules/notification/broadcasts/{broadcast.service,broadcasts.controller,broadcast.dto}.ts`
    and README;
    `apps/web/src/{lib/broadcast-view.ts, lib/server/broadcasts.ts, actions/broadcast.actions.ts, components/broadcasts/*, app/(consumer)/broadcasts/[broadcastId]/page.tsx, app/(consumer)/events/[eventId]/broadcasts/page.tsx, app/(consumer)/events/[eventId]/page.tsx, app/api/broadcasts/export/route.ts}`
    and messages;
    `apps/business/src/{lib/broadcast-form.ts, lib/server/broadcasts.ts, lib/group-nav.ts, actions/broadcast.actions.ts, actions/action-result.ts, components/groups/broadcast-{composer,campaigns}.tsx, app/(dashboard)/g/[groupId]/broadcasts/page.tsx, app/api/broadcasts/export/route.ts}`
    and messages; tests and e2e (below); ADR-112 amendment; PRD q703 note, q704 and q705; the feature
    map §32; CLAUDE.md and `.claude/rules/web-consoles.md`.

  **Acceptance, proven in two browsers against a live `api-core` and `api-worker`.**
  - **`apps/web/e2e/broadcasts.spec.ts`: 20/20 (10 in Chromium, 10 in WebKit).**
    - An organizer publishes a `standard` event with two Going.
    - The composer shows the API's counts (Going 2, Maybe 0), and an empty audience disables Send.
    - A send lands in `organizer_broadcasts` and the fan-out writes 2 recipients. The list reads
      notified 2.
    - A recipient opens the deep link and the row reads opened 1.
    - A stranger, and a person left out of a custom segment, get the not-found page.
    - A signed-out visitor goes to `/login?next=/broadcasts/:id`.
    - A custom segment of one writes 1 recipient.
    - The third send is refused with the wait worded, and nothing is stored.
    - The Going CSV has the header, both ids and no `@`.
    - With the flag off, the composer and downloads go, the history stays, and the recipient can
      still read.
    - A non-organizer gets not-found on the composer.
    - axe finds nothing on the composer or the recipient's page.
  - **`apps/business/e2e/group-broadcasts.spec.ts`: 2/2 (Chromium, WebKit).**
    - Broadcasts is in the nav.
    - The count equals the API's preview, and axe finds nothing.
    - Every member: 2 recipients, read through `/me/broadcasts/:id`, then opened 1 and notified 2.
    - A picked member: 1 recipient, 404 for the other member.
    - The third send is throttled with 2 rows stored.
    - The member CSV has the header and both ids, and no `@`.
  - `groups-flow.spec.ts` (4/4, with `apps/web` served) now sweeps `/broadcasts` for axe and CSP.
    `api-worker`'s log shows each fan-out ("page 0: 2 addressed", "1 addressed").
  - **Unit:**
    - contracts `broadcasts.test.ts` 27, including a property that the worded wait is never shorter
      than the real one and at most a minute longer;
    - API `broadcasts.test.ts` + `broadcast-sources.test.ts` 45 (the rules read, open or closed, and
      the route order);
    - web `broadcasts.test.ts` 20: the route files behind `broadcastPath`, the seeded template and the
      relay; the picker's population; the action's body, key, 429, 422 and redirect; the copy in six
      wait shapes; the relay's checks;
    - business `broadcasts.test.ts` 12 and `group-nav.test.ts`. The nav node is drawn exactly for the
      roles the catalogue grants `permission.group.broadcast`.

  **What the browser runs found.**
  1. Under `cacheComponents` a `notFound()` arrives after a streamed **200**. The spec asserts the
     heading, as `events.spec.ts` does.
  2. A third send less than a minute after the first was worded **"24 hours 0 minutes"**. That is
     correct arithmetic and bad copy, hence `broadcastWaitUnits`.
  3. **WebKit left the title empty after `fill()`** once. The spec fills through `toPass` and reads the
     value back. The WebKit custom-segment test took 60 s, so it retried there.
  4. Every person in the event picker read **"Somebody without a display name"**. `PROFILE_NAMES`
     reads the profile row that registration never writes, so an organizer cannot tell whom they are
     picking. Recorded as **q705**, not changed here.
  5. The API's `OpenAPI` digest: additions only (`/broadcasts/rules`).

  **Gates.**
  - `pnpm format:check`, `pnpm lint` (10/10) and `pnpm typecheck` (13/13) green.
  - `pnpm turbo run test --continue`:

    | package   | result                                 |
    | --------- | -------------------------------------- |
    | config    | 68                                     |
    | contracts | 2,365                                  |
    | ui        | 296                                    |
    | ui-native | 324                                    |
    | game      | 49                                     |
    | web       | 537                                    |
    | admin     | 343                                    |
    | business  | 286                                    |
    | mobile    | 281                                    |
    | api       | 8,424 passed, 1 skipped, **12 failed** |

    Of the API failures:
    - **11** are the untracked `test/quality/claude-md.test.ts` from the unfinished `.claude/rules`
      move, as at P88a–c.
    - **1** is `services/appointments-suggestion.test.ts` ("refuses a time that is not one of the
      business's slots"). It builds a slot from the real clock and adds 30 minutes, which at this
      hour falls outside the window (`not_in_window`, not `misaligned`). No services code is in this
      diff.

  - `test:integration` was **not run**: no SQL, migration or entity changed.
