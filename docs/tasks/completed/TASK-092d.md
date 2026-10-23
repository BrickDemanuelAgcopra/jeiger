- [x] TASK-092d · 2026-09-26 · MON-1, MON-2 · **Revenue Streams read and staging fee fixtures — API** (ADR-124, PRD §12
      q807–q809).
  - **First, the split.** The original TASK-092d carried nine systems and three acceptance criteria, so it was split
    under the overflow rule before any code: **092d** (this), **092f** per-group Pro pricing + free Starter, **092g**
    value drivers (ad-free conversion, support routing, early access, boost SKUs), **092h** ARPU/ARPPU, LTV,
    forecasting and the CPM / per-market ad splits (q512, q786); all run before 092e (the consoles). Feature map §39's
    "LTV … are TASK-092d" re-pointed at 092h.
  - **Catalogue** (`packages/contracts/src/revenue-streams.ts`): `FEE_STREAM_CATALOGUE` files every `FEE_STREAMS`
    entry by the `MON-*` line that names it (`launch` = `MON-2`, 13 streams; `second_wave` = `MON-3`); `boost` is
    named by none and is `wave: null` (q807). `LAUNCH_FEE_STREAMS` + a `LaunchFeeStream` type, so a table keyed on it
    must price every launch stream.
  - **Read**: `feeRowStatesAt` (in force / superseded / scheduled / inactive; one in force per region × plan ×
    partner key, ties to the smaller id as `rankFeeCandidates` does) and `revenueStreamsOf` (every stream listed,
    `priced`/`scheduled`/`unpriced`, coverage, next change, launch counts). `GET /api/v1/admin/fee-schedule/streams?at=`
    on `AdminFeesController`, `@AdminOnly()` + `permission.plan.read`.
  - **Staging fixtures**: `MonetizationStagingSeedContributor` (order 65) writes a `CA`/`CAD` row per launch stream
    plus two plan variants (`premium` ticket fee 0, `organizer_pro` venue commission 7.5%), each noted "Staging
    fixture — not a price", by derived id (`seedId('fee', n)`, `5eed0004`) with `ON CONFLICT (id) DO NOTHING` and an
    `admin_audit` `fee_schedule.seed` row per row written. **No global row**: `LedgerService.recordPriced` does not
    catch `FeeCurrencyMismatchError`, so a `CAD` global row would fail every staging charge in another currency to
    record (q808). The entitlement contributor now publishes every plan id under `SEED_PLAN_KIND`. **Found in
    self-review:** a `needs: ['plan']` would have thrown `UnmetSeedDependencyError` on a staging with no plans and
    stopped every later contributor (businesses, media, role grants), so the contributor declares no `needs` and
    defers a missing plan variant instead (unit-tested). Production stays empty (the seed guard; migrations write no
    row — asserted).

  **Files.** `packages/contracts/src/{revenue-streams(new),index}.ts`, `packages/contracts/test/revenue-streams.test.ts`
  (new); `apps/api/src/modules/monetization/{staging-seed.contributor.ts(new),monetization.module.ts,README.md,
fees/{admin-fees.controller,fee.service,fee.store,dto/fees.dto}.ts}`;
  `apps/api/src/modules/entitlement/staging-seed.contributor.ts`; `apps/api/src/infra/staging-seed/staging-seed.ids.ts`;
  `apps/api/test/{integration/revenue-streams.integration.test.ts(new),modules/monetization/staging-fee-fixtures.test.ts(new),
infra/staging-seed.test.ts,contract/openapi-surface.json}`; `docs/adr/{ADR-124-revenue-streams-and-staging-fees.md(new),README.md}`,
  `docs/JEIGER_PRD.md` (q807–q809), `docs/JEIGER_PDD.md` (§13), `docs/jeiger-feature-map.md` §39, both task files.

  **Verification.**
  - **Acceptance — every launch stream listed with its rows or as unpriced; the seed idempotent, production empty**:
    `revenue-streams.integration.test.ts` (4, every migration applied): an empty `fee_schedule` after all migrations
    and all 18 streams listed, 13 launch `unpriced`; the seed writes 15 rows + 15 audit rows, launch `priced` 13, `CA`
    coverage, the `premium` plan row beside the region row, `api_overage`/`virtual_goods`/`boost` still unpriced; a
    rerun writes 0 rows and 0 audit rows; the real resolver charges the fixtures (ticket 6,000 → 330 on the ladder,
    `premium` 0, `organizer_pro` 750 on 10,000) and nothing for `US`/`USD`; a deactivated fixture stays inactive across
    a rerun and its stream reads `unpriced` (launch 12/1).
  - **Mutation checks**: the tie-break flipped (1 contracts test fails), the plan dropped from the row key (3 fail),
    `.orIgnore()` removed (2 integration tests fail on `fee_schedule_pkey`); each restored.
  - Unit: contracts 122 files / 2,608 (revenue-streams 10, incl. a `fast-check` law holding the in-force row to the
    resolver's pick); api 470/471 files, 8,757 passed — the 11 failures are all the untracked `claude-md.test.ts`
    (the in-progress CLAUDE.md restructure), as at 092c; staging-fee-fixtures 8 + staging-seed 26 after the `needs`
    fix; `admin-routes` and the OpenAPI contract green, digest regenerated (one path).
  - Integration: the nine suites that construct `FeeStore`/`FeeService` plus the new one — **10/10 files, 161 passed**.
  - `pnpm format:check` ✓ · `pnpm turbo run lint typecheck` 23/23 ✓ (api re-run after the last test edit).
  - `pnpm outdated`: unchanged since TASK-092b (the Expo 57.0.x patch set, `rrule-temporal` and `socket.io` holds).
  - No CLAUDE.md edit (mid-restructure in the working tree).
