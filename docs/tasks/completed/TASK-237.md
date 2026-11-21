- [x] TASK-237 · 2026-11-20 · CS-3 · EVT-8 · OPS · apps/api/test/modules/event/support/event-fakes.ts, apps/api/test/modules/event/event-negotiation-provider.test.ts, apps/api/test/modules/event/event-store.test.ts, apps/api/test/modules/costshare/cost-share-settlement.test.ts, apps/api/test/infra/alert-rules-promtool.test.ts · verification:
  - `pnpm --filter @jeiger/api typecheck` (tsconfig.test.json) and `lint` clean; prettier clean on the five files.
  - The 18 failures were read from CI run 44758382851's API blob reports (shards 1/2 and 2/2). The fixes are proved by the next CI run on main (tests run on the CI box only, owner 2026-10-25).
  - **CI run 44771806852 (f3e20b78): API tests unit 1/2 and 2/2 both green.** Shard 2/2 was also green in run 44768086898 (fbd61044); that run's shard 1/2 was cancelled when f3e20b78 was pushed.
  - The same run found one more web drift from TASK-230, fixed here: `apps/web/test/unit/event-actions.test.ts` posted the removed `estimatedCost` box and expected the override. It now posts `otherCost` and expects `otherCostMinor` with the override cleared. The RPS Challenge case posts `otherCost` too, so it proves the box is dropped instead of passing vacuously.
  - **CI run 44796347848 (ac823492)**, unit jobs:
    - Web: `event-actions.test.ts` green (22). `face-off-clock.test.tsx`'s first test hit the 5 s default once; it uses fake timers, passed in run 44771806852 on the same code, and now has 20 s for its cold render.
    - Admin: 1075 passed. API: both shards green. Native: green.
  - **Playwright, same run (WebKit):**
    - business 1/2, admin 1/2 and admin 2/2 passed. web 2/2 passed.
    - business 2/2 never reached a spec: `db:migrate:cql` timed out on the CI box's Cassandra (`127.0.0.1:9042 did not reply before timeout 12000 ms`). That's an infrastructure flake.
    - web 1/2: 142 passed, 1 flaky (`a11y` "exactly one h1", 30 s timeout then green on retry), 8 did not run, 2 failed on every retry. Both failures were drift, fixed here:
      - `brand.spec.ts`: a brand with no favicon now gets the core J mark (`/favicon.ico`, `/icon.svg`, TASK-231 `layout.tsx`), and the spec asserts those two instead of none.
      - `events.spec.ts`: since TASK-230, the Other costs box shows the API's `no_cost` send precondition when an estimate line has no usable price. That is an alert in the form, but not on a share. The spec now asserts the share table and `share-errors` are clean.
  - **CI run 44811394873 (02dd5c53):**
    - **Every unit job green, for the first time since at least 2026-11-12:** config 80, contracts 3809, game 50, ui 380, business 957 (reached for the first time), web 1886 (face-off-clock 4.4 s for its 4 tests), admin 1075, native, API 1/2 + 2/2 + app boots.
    - **Playwright:** business 1/2, business 2/2, admin 1/2 and admin 2/2 passed. Web 1/2 passed 151, including the brand and events fixes; 1 was flaky; 1 failed.
      - The failure: the a11y "exactly one h1" sweep, about 20 page loads in a 30 s test, stalled at a different page on each attempt. It now gets 5 s per page.
    - **Web 2/2:** 138 passed, 2 flaky, 1 failed (`meetup-invitations`).
      - Attempts 1–2 hit the `beforeAll` 30 s limit (seed and flag writes).
      - Attempt 3 found Send disabled with "Publish the Meetup first". The trace shows the Publish POST got no response (status -1). The spec's `getByRole('button', { name: 'Publish' })` count reached 0 while the action was in flight, because `loading` replaces the name. The spec then navigated away and aborted the publish.
      - This was a test race, not an app bug. The invitations, check-in and photos specs now wait for `getByTestId('publish-event')` to go. The invitations and Canva `beforeAll` hooks get 120 s.
  - **CI run 44830676609 (9b5c89a7):**
    - Every unit job green again.
    - **Playwright:** web 1/2 153 passed (the one-h1 sweep green). Web 2/2 140 passed, 1 flaky (`meetup-checkin`); `meetup-invitations` green. Business 1/2 127 and 2/2 126 passed. Admin 2/2 181 passed.
    - Admin 1/2: 179 passed, 2 flaky, 2 failed. Both failures hit the 30 s test timeout on every attempt. Admin 1/2 passed in the two runs before on the same code, so this was load timing, not drift or an app bug:
      - `analytics.spec.ts` "every Analytics console renders": ten page loads in one test. It now gets 6 s per page.
      - `ad-inventory.spec.ts` "the email slot": five server actions and a page load. It now gets 60 s.
  - **CI run 44843134909 (8cb36290):** every unit job green, plus admin 1/2, business 1/2 and business 2/2 and web 1/2. Admin 2/2 passed 176, but 5 passed only on retry, each after running past 30 s (`cms`, `community-talk`, `enterprise-ads` ×2, `value-drivers`). That is the same load timing a fourth time, so the whole-test default in `apps/web` and `apps/admin` `playwright.config.ts` goes from 30 s to 60 s, as business has had all along with no such failures. A slow step still fails at `expect`'s 10 s.

  Original task:
  - [ ] TASK-237 · CS-3 · EVT-8 · OPS · **The 18 red API unit tests on main** (owner, 2026-11-20).
  - **Why:** main's CI has been red since at least 2026-11-12. All 18 failures were tests that did not follow code changes. No product code was wrong.
  - **Causes and fixes:**
    - **TASK-230 (8c0fcdcf) added `EventStore.themeQuantitiesFor`, and the test doubles never gained it** (15 tests). `FakeEventStore` now keeps quantities and replaces them as the store does: a staying product keeps its quantity unless named, a new one counts once. The provider test's stub answers it too. That fixes 7 "is not a function" failures (event lifecycle, negotiation provider, cost-share seams) and 8 event-series ones. The series service catches the error per occurrence, so it made too few dates rather than throwing.
    - The store test expected theme rows without the new `quantity` column (1).
    - **TASK-230's `otherCostMinor`:** the settlement test's store stub lacked it, so `Number(undefined)` made the final cost `NaN` (1). The stub now answers `null`, and a new case proves other costs are added to the computed estimate and not to an override.
    - **TASK-235 (2bfd3885) routes Watchdog to `jeiger-watchdog`** (the AWS relay's dead-man's switch). The amtool routing test still expected `jeiger-null` (1). It now expects the new receiver.

Part: Part G
