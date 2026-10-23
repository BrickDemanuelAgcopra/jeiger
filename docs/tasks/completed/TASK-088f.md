- [x] TASK-088f · 2026-09-25 · PRD SOC-4 · Feature map §19, §40 · ADR-113 and ADR-114 (amendments) ·
      **PRD §12 q707–q708 (new); q700, q701, q703 updated** · **Admin consoles — official events and
      Content ▸ Talk, and the consumer's "Official" label.** Acceptance — Playwright.

  **What was built.**
  - **Events ▸ Community/Elite** (`apps/admin`): the official-events console on top of P55's list. A rules
    panel (the `community_events` switch, the formats whose switch is on, what is not offered and why) and a
    create form built from `GET /admin/community/events/rules`, with no price, venue, group or repeat control.
    An official row now opens `/events/community-elite/:eventId`: a summary from P55's admin row (so the
    Read-only Auditor sees it), the lifecycle controls `officialEventActions` allows (publish, cancel with a
    reason, archive once ended or cancelled, restore, delete a draft), and the edit form read from the event's
    own organizer view. Writes ask `permission.community.manage`; every success redirects with a closed-list
    `?done=` outcome. Forms dispatch from `onSubmit`, so a refusal keeps what was typed.
  - **Content ▸ Talk** (`/content/talk`, `/content/talk/:threadId`): the queue in every status with status,
    city and category filters; a thread's screen with every reply; remove (with a reason) and lock/reopen;
    the taxonomy read; and `forum.*` and `talk_forum` explained through their editors. The console needed
    **`GET /admin/forum/threads/:threadId`**, added on the owner (the public read answers `published` only).
    §40's **Notifications ▸ Campaigns** node moved from TASK-088 to TASK-090 (a platform-wide campaign is
    CMS-1's, q700), so `TASK-088` could be marked built.
  - **Consumer surfaces (q703).** The `community` kind reads "Official event" (en/es), and the event page says
    "Run by JEIGER Community"; nothing presents `organizerUserId`. The organizer controls on an official event
    offer no Publish, Copy or Boost. `/events/new` offers `CONSUMER_CREATABLE_EVENT_TYPES`: since P88c it had
    offered `community` (and `template`) to any plan granting the key, and every submit was refused.
  - **API.** A broadcast about an official event is sent as **"JEIGER Community"**. The sender's name is frozen
    on the row at send and carried in the push and inbox copy, so hiding it on a page would not have been
    enough. `BroadcastSubjectDescription.sentAs: 'platform'` is answered by the `event` source for an official
    event; `sender_user_id` still records who pressed Send. **Found in review:**
    `AdSubjectsService.assertOrganizerOwned` let the staff member an official event names buy it an Event
    Boost on their own card (q701's rule, by another door). It now refuses the kind with `subject_not_owned`.
  - `@jeiger/contracts`: `OFFICIAL_EVENT_TYPE`, `isOfficialEventType`, `CONSUMER_CREATABLE_EVENT_TYPES`;
    `AdminForumThreadPageSchema`, `AdminForumReplyPageSchema`, `AdminForumSettingsSchema`,
    `AdminForumDecisionSchema`. The API's `OFFICIAL_EVENT_TYPE` re-exports the contracts constant.

  **Files.** `packages/contracts/src/{event.ts, forum.ts}`, `test/official-and-talk-admin.test.ts`;
  `apps/api/src/modules/{notification/broadcasts/{broadcast-audience.registry.ts, broadcast.service.ts},
rsvp/contributors/event-broadcast-audience.ts, social/forum/admin-forum.controller.ts,
event/official/official-event-rules.ts, ads/campaigns/ad-subjects.service.ts}`,
  `apps/api/test/{modules/notification/{broadcasts,broadcast-sources}.test.ts, modules/social/forum.test.ts,
modules/ads/organizer-boost.test.ts, contract/openapi-surface.json}` (one operation added);
  `apps/admin/src/{lib/{official-events.ts, talk-console.ts, nav.ts, server/{community.ts, forum.ts}},
actions/{official-events,talk}.actions.ts, components/{community/{official-events.tsx, event-screen.tsx,
event-table.tsx}, talk/talk-rows.tsx}, app/(admin)/{events/community-elite/{page.tsx, [eventId]/page.tsx},
content/talk/{page.tsx, [threadId]/page.tsx}}}`, `apps/admin/test/unit/{official-events, talk-console, nav,
server-boundary}.test.ts`, `apps/admin/e2e/{community-talk.spec.ts, support/fixtures.ts}`;
  `apps/web/src/{app/(consumer)/events/{[eventId]/page.tsx, new/page.tsx},
components/events/organizer-actions.tsx}`, `apps/web/messages/{en,es}.json`,
  `apps/web/test/unit/official-event.test.tsx`, `apps/web/e2e/{official-event.spec.ts, support/fixtures.ts}`;
  docs: feature map §19, PRD §12, ADR-113/114, CLAUDE.md (mirrored in `.claude/rules/web-consoles.md`),
  Pending_Tasks (088g and 090 notes).

  **Verification.**
  - Playwright `apps/admin` `community-talk.spec.ts`: **10/10** (Chromium + WebKit). It covers:
    - create refused while the switch is off, with the title kept;
    - create → edit → publish → cancel → archive → restore, each checked **in the `events` row** (`community`,
      `is_paid` false, no group, no venue, the cancel reason);
    - delete a draft (the row gone);
    - the Read-only Auditor sees both pages and no control;
    - Talk: remove a reply, lock, remove the thread, each checked in `forum_*`, with the removed thread still
      readable through the new admin read.
  - Playwright `apps/web` `official-event.spec.ts`: **6/6** (Chromium + WebKit). It covers:
    - signed out: "Official event", "Run by JEIGER Community", and no staff name;
    - the Community Manager gets no Publish or Copy;
    - a broadcast from the web composer is stored with `sender_name = 'JEIGER Community'`, fanned out by
      `api-worker`, and the recipient's page reads "JEIGER Community · …" with no staff name.
  - Full `apps/admin` suite (Chromium): 70 passed, 4 failed, none from this branch.
    - `community.spec` scheme test: the local P57 pilot row (403 on a Meetup draft), as recorded.
    - `verification.spec`: registration throttle 429.
    - `a11y` sidebar: the same 429; it passes on rerun, as does the axe sweep over every console screen,
      the new pages included.
    - `ai.spec` "every child explains its rules": a strict-mode duplicate of "the model is never asked" on
      AI/Dating/T&S pages this diff does not touch.
  - Mutation checks:
    - dropping `sentAs` fails the broadcast test;
    - dropping the official-event Boost refusal fails `organizer-boost.test.ts`;
    - drawing Copy for an official event fails `official-event.test.tsx`.
  - Gates:
    - `pnpm format:check`, `pnpm lint` (10/10) and `pnpm typecheck` (13/13) green.
    - `turbo run test --continue`: config 68, game 49, business 286, contracts 2,382, admin 366, web 558,
      ui 296, ui-native 324, mobile 281.
    - api: 8,426 passed, 5 skipped, **11 failed**. All 11 are the untracked `test/quality/claude-md.test.ts`
      from the unfinished `.claude/rules` move.
    - `production-mode.e2e` timed out only under the parallel run; it passes alone, with `admin-routes` and
      `route-shadowing` (18/18).
    - `test:integration` was **not run**: no SQL, migration or entity changed (the new route reads
      `ForumStore.findThread`, which already existed).
