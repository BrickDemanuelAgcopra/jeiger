- [x] TASK-088g · 2026-09-25 · PRD NOT-1, SOC-4 · Feature map §19, §32 · The phone: the broadcast a push opens,
      and the Talk forum (board, composer, thread), plus P88f's official-event label on the phone.

  **What was built.**
  - **The broadcast a push opens.** `app/broadcasts/[broadcastId].tsx` over `GET /me/broadcasts/:id`. Its path is
    `BROADCAST_DEEP_LINK_TEMPLATE`, so the push's `data.deepLink` lands on it with no mapping. A test resolves the
    template through `pathFromDeepLink` and asserts the route file exists. The screen shows the sender the API
    sent ("JEIGER Community" for an official event). A 404 reads the same for "missing" and "not yours". A 401
    offers sign-in and comes back to the same broadcast. "Open …" goes to `broadcastSubjectPath`. The phone has no
    composer: §32 names none.
  - **Talk.** You ▸ Talk opens `/talk`, `/talk/new` and `/talk/:threadId`, the web's paths:
    - **The board** keeps city, category and order as `?city=&category=&sort=`, and ignores a value that is not an
      id or a known order.
    - **The composer** asks for the city first. It is bounded by that city's `GET /forum/rules`, and stores the
      answer tagged with the city it is for, so an answer for the previous city is never drawn.
    - **The thread** shows replies oldest first, with "Later replies". After a write it re-reads what it showed
      plus one (`forumRepliesUpTo`). It has reply, edit, withdraw and report sheets, drawn only where the post's
      `can*` says so, and Share uses the `https` link.
    - What stands in for a form is `forumComposerState` and `forumReplyBox`, one sentence each. A refusal keeps
      every field: `forumProblemOf` reads it through `forumRefusalOf` and binds field errors from both the 400
      envelope and a 422's `details.fieldErrors`.
  - **Official events on the phone (q703).** The event screen says "Official event" and "Run by JEIGER Community",
    and draws no Boost for the kind (q701).
  - **Moved to `@jeiger/contracts`** before the second copy existed: `forumCategoryOptions` and
    `forumCategoryOptionLabel` (from `apps/web` `categoryOptions`), `forumReportNoteRequired` (from the web report
    form) and `broadcastSubjectPath` (from the web page). The web re-exports them under its old names.
    - One deliberate change: a report reason the list does not hold now **requires** a note (it did not before).
      The web cannot reach this case, because its choice is initialised from the list.

  **Files.** `packages/contracts/src/{forum.ts, broadcasts.ts}`, `test/{forum,broadcasts}.test.ts`;
  `apps/web/src/{lib/forum-view.ts, components/forum/forum-forms.tsx, app/(consumer)/broadcasts/[broadcastId]/page.tsx}`;
  `apps/mobile/app/{broadcasts/[broadcastId].tsx, talk/{index,new,[threadId]}.tsx, (tabs)/profile.tsx,
events/[eventId]/index.tsx}`, `apps/mobile/src/{lib/{api/{forum,broadcasts}.ts, forum-copy.ts, forum-routes.ts},
components/forum/PostActions.tsx}`, `apps/mobile/test/p88g-{logic,screens,official-event}.test.{ts,tsx}`,
  `apps/mobile/e2e/{talk.test.ts, support/fixtures.ts}`, `apps/mobile/README.md`; docs: feature map §19 and §32,
  CLAUDE.md (mirrored in `.claude/rules/mobile.md`).

  **Verification.**
  - **Detox** `e2e/talk.test.ts`: **6/6, twice** (119 s, then 47 s). Run on the `jeiger_detox` AVD with the
    embedded-bundle debug APK (`-DdetoxEmbedBundle=true`, `android.attached.debug`) against the live `api-core`,
    with `api-worker` started for the fan-out. It covers:
    - the broadcast's `jeiger://broadcasts/<id>` link opens, and `organizer_broadcast_recipients.opened_at` goes
      from `NULL` to set;
    - the city's board lists the thread, and a reply is stored `published`;
    - a report on another person's reply writes a `reports` row as `talk_post`;
    - withdrawing one's own reply deletes the `forum_replies` row;
    - a thread is started with its city and category;
    - the second thread meets the daily allowance, with the title still in the field and no second row.
  - The first run failed 2/6, both in the spec rather than the screens:
    - it expected a tombstone for a withdrawn reply, but the API deletes a reply (only a thread keeps a
      tombstone);
    - a fixture read `city_id`, but the column is `location_id`.
  - Flags, `forum.limits` and every run row are back to the shipped state afterwards (checked in SQL).
  - **Jest** (mobile): 326 passed. The new files are:
    - `p88g-logic` (24): request paths, 404 → `null`, parallel reply pages with de-duplication, a refusal sweep
      that builds one answer per `FORUM_REFUSALS` entry, and the wait wording;
    - `p88g-screens` (18): every reply-box and composer state, a refusal keeping the fields, controls only
      where `can*` allows, withdraw → board, and a report with a required note;
    - `p88g-official-event` (3).
  - Mutation check: drawing Report regardless of `canReport` fails `p88g-screens`.
  - Gates:
    - `pnpm format:check` green; `turbo run lint typecheck` 23/23.
    - `turbo run test --continue`: config 68, contracts 2,389, web 558, game 49, business 286, admin 366,
      ui 296, ui-native 324, mobile 326.
    - api: 8,430 passed, 1 skipped, **11 failed**, all 11 in the untracked `test/quality/claude-md.test.ts`
      from the unfinished `.claude/rules` move (as at P88f).
    - `test:integration` was **not run**: no API code, SQL, migration or entity changed.
