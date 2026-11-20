- [x] TASK-237 · 2026-11-20 · CS-3 · EVT-8 · OPS · apps/api/test/modules/event/support/event-fakes.ts, apps/api/test/modules/event/event-negotiation-provider.test.ts, apps/api/test/modules/event/event-store.test.ts, apps/api/test/modules/costshare/cost-share-settlement.test.ts, apps/api/test/infra/alert-rules-promtool.test.ts · verification:
  - `pnpm --filter @jeiger/api typecheck` (tsconfig.test.json) and `lint` clean; prettier clean on the five files.
  - The 18 failures were read from CI run 44758382851's API blob reports (shards 1/2 and 2/2). The fixes are proved by the next CI run on main (tests run on the CI box only, owner 2026-10-25).
  - **CI run 44771806852 (f3e20b78): API tests unit 1/2 and 2/2 both green.** Shard 2/2 was also green in run 44768086898 (fbd61044); that run's shard 1/2 was cancelled when f3e20b78 was pushed.
  - The same run found one more web drift from TASK-230, fixed here: `apps/web/test/unit/event-actions.test.ts` posted the removed `estimatedCost` box and expected the override. It now posts `otherCost` and expects `otherCostMinor` with the override cleared. The RPS Challenge case posts `otherCost` too, so it proves the box is dropped instead of passing vacuously.

  Original task:
  - [ ] TASK-237 · CS-3 · EVT-8 · OPS · **The 18 red API unit tests on main** (owner, 2026-11-20).
  - **Why:** main's CI has been red since at least 2026-11-12. All 18 failures were tests that did not follow code changes. No product code was wrong.
  - **Causes and fixes:**
    - **TASK-230 (8c0fcdcf) added `EventStore.themeQuantitiesFor`, and the test doubles never gained it** (15 tests). `FakeEventStore` now keeps quantities and replaces them as the store does: a staying product keeps its quantity unless named, a new one counts once. The provider test's stub answers it too. That fixes 7 "is not a function" failures (event lifecycle, negotiation provider, cost-share seams) and 8 event-series ones. The series service catches the error per occurrence, so it made too few dates rather than throwing.
    - The store test expected theme rows without the new `quantity` column (1).
    - **TASK-230's `otherCostMinor`:** the settlement test's store stub lacked it, so `Number(undefined)` made the final cost `NaN` (1). The stub now answers `null`, and a new case proves other costs are added to the computed estimate and not to an override.
    - **TASK-235 (2bfd3885) routes Watchdog to `jeiger-watchdog`** (the AWS relay's dead-man's switch). The amtool routing test still expected `jeiger-null` (1). It now expects the new receiver.

Part: Part G
