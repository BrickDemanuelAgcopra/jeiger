- [x] TASK-088e · 2026-09-25 · PRD SOC-4 · Feature map §19 ("Talk forum (categories/cities, threads, replies,
      report)") · **Talk forum — web surface** over P88b's API.

  **Files.**
  - `packages/contracts`: `src/forum.ts` (`FORUM_BOARD_PATH`, `forumThreadPath`, `FORUM_REFUSALS` +
    `forumRefusalOf`, `forumQuotaOf`, `forumComposerState`, `forumReplyBox`), `src/errors.ts`
    (`detailFieldErrorsOf`, generalised from `broadcastFieldErrorsOf`, which now delegates),
    `src/broadcasts.ts`, `test/forum.test.ts`.
  - `apps/web`: `app/(consumer)/talk/page.tsx` (board: city, category and order filters as link
    parameters, paging, the start link by `forumComposerState`), `talk/new/page.tsx` (the city first,
    then a composer bounded by that city's `GET /forum/rules`), `talk/[threadId]/page.tsx` (thread,
    replies oldest first in pages of 50, reply box by `forumReplyBox`, edit/withdraw/report);
    `components/forum/forum-forms.tsx`; `actions/forum.actions.ts`; `lib/server/forum.ts`;
    `lib/forum-view.ts`; `lib/routes.ts` (`/talk` public); the consumer nav; `messages/en.json` and
    `es.json`; `test/unit/forum.test.tsx`, `test/unit/routes.test.ts`; `e2e/talk.spec.ts`,
    `e2e/a11y.spec.ts` (`/talk`, `/talk/new`), `e2e/support/fixtures.ts`.
  - Docs: the feature map §19 row, PRD §12 **q706** (the city picker offers the first 100 supported
    cities and says so), CLAUDE.md (and the mirrored `.claude/rules/web-consoles.md`).

  **Decisions.** The flag stops new posts only, so the board, editing, withdrawing and reporting stay drawn
  when `talk_forum` is off. A thread may be filed under a category of any of the four kinds (q696), so the
  picker groups all four. There is no forum-side report queue: the report form says reports go to Trust &
  Safety. The admin Content ▸ Talk console is TASK-088f; the phone is TASK-088g.

  **What the browser runs found.**
  1. **React 19 resets a `<form action>` after the action settles, a refusal included.** A thread refused
     for the daily allowance came back with a blank title. Once the title was held in state, the
     **category select** was still reset. Forms now dispatch from `onSubmit` in a transition
     (`useForumForm`), keep `action` for no-JS posting, and hold fields in state. The spec asserts the
     title and the category both survive.
  2. A withdrawn **reply is deleted** (flat replies have nothing hanging off them), not tombstoned. My copy
     said otherwise and was corrected. A withdrawn thread is a tombstone only while any reply row exists,
     so "has replies" is the replies read's `total`.
  3. A same-page write (edit, withdraw a reply) now uses `refresh()` rather than a `redirect()` back to a
     rebuilt URL.
  4. `bg-primary` is not a utility in this app (`design-tokens.test.ts`); the start link is `Button asChild`.
  5. WebKit emptied a `fill()` on the required report note, which silently blocked the submit. The spec
     now reads every fill back.

  **Verification.**
  - Playwright `talk.spec.ts`: **12/12** (Chromium and WebKit). It covers:
    - a signed-out read;
    - city → composer with `maxlength` from the configured `forum.limits` (80/400/300, not the ceilings);
    - a thread start checked in `forum_threads`;
    - the allowance refusal worded as a wait, with the draft kept;
    - city filter → reply, checked after a reload and in `forum_replies`;
    - a report reaching `reports` as `talk_post`;
    - withdrawing a reply, rewording the thread;
    - flag off: no reply box and no start link, while edit and withdraw stay;
    - withdrawing the thread → `?done=withdrawn` → the row gone → "Page not found".
  - `a11y.spec.ts` + `csp.spec.ts` + `talk.spec.ts` on Chromium: 53 passed. The contrast test is the
    suite's existing expected failure.
  - Mutation check: removing the path guard from the (since-removed) `returnTo` reader failed its test.
    `forumReplyBox`'s "sign-in only when that is what is missing" is a fast-check property.
  - Gates:
    - `pnpm format:check`, `pnpm lint` (10/10) and `pnpm typecheck` (13/13) green.
    - `pnpm turbo run test --continue`: config 68, game 49, contracts 2,377, business 286, admin 343, web 554.
    - api 8,421 passed, 5 skipped, **11 failed**. The 11 are the untracked `test/quality/claude-md.test.ts`
      from the unfinished `.claude/rules` move, as at P88a–d.
    - `production-mode.e2e.test.ts` and `ui` `tokens.test.ts` (a 5.8 s run against a 5 s timeout) failed
      only under the parallel run and pass alone (4/4 each).
    - `test:integration` was **not run**: no SQL, migration or entity changed, and the API is untouched.
