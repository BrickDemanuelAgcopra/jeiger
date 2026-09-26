# ADR-124 — Revenue Streams: every fee stream by the requirement that names it, "unpriced" as a value, and staging-only fee fixtures

- **Status:** Accepted
- **Date:** 2026-09-26
- **Task:** P92 · TASK-092d (split from the original TASK-092d; 092f–092h own the rest)
- **Refs:** PRD `MON-1`, `MON-2`, `MON-3`, `MON-4` · feature map §39 ("every stream below maps to an admin component so
  pricing, fees and eligibility are data, not code"), §40 (Monetization ▸ Revenue Streams) · ADR-021 (plans; the
  empty matrix), ADR-121 (attribution) · PRD §12 q33, q789, q807–q809

## Context

`fee_schedule` ships empty (q33): every amount is a commercial decision, and a stream with no row charges nothing, the
reversible direction. `GET /admin/fee-schedule` lists rows, so a stream nobody priced is simply absent from it — it
reads exactly like a stream that does not exist. The P92 prompt asked to "seed `fee_schedule` for every launch stream
with region/plan variants"; q789 kept production empty and moved the seed to staging.

The original TASK-092d carried nine systems and three acceptance criteria. It was split under the overflow rule:
**092d** (this: the read and the staging fixtures), **092f** (per-group Pro pricing, free Starter), **092g** (value
drivers: ad-free conversion, support routing, early access, boost SKUs), **092h** (ARPU/ARPPU, LTV, forecasting, the
CPM and per-market ad splits). All four run before **092e**, the consoles.

## Decision

### 1. A catalogue of which requirement names each stream

`FEE_STREAM_CATALOGUE` (contracts) records for every `FEE_STREAMS` entry its **wave** — `launch` (`MON-2`),
`second_wave` (`MON-3`), `later` (`MON-4`) — and the words it is named by; `LAUNCH_FEE_STREAMS` and the
`LaunchFeeStream` type are derived from it. `ad_cpm` is the auction's (q508); `subscription_business` is `MON-3`'s
restaurant add-ons, because `MON-2` names only consumer and organizer subscriptions. **`boost` is named by no `MON-*`
line** and is catalogued `wave: null` rather than filed under a wave nobody wrote (q807). A test holds each launch
and second-wave entry's words to `MON-2`'s and `MON-3`'s text.

### 2. Row states, and "unpriced" as a value

`feeRowStatesAt(rows, at)` gives every row one state: **in force** (active, in effect, and the latest for its own
region × plan × partner key — ties to the smaller id, `rankFeeCandidates`' tie-break), **superseded**, **scheduled**
or **inactive**. `revenueStreamsOf(rows, at)` lists **every** stream in catalogue order with its status — `priced`
when a row is in force, `scheduled` when none is but one will be, `unpriced` otherwise — the coverage of the rows in
force (global, regions, plans, partners, currencies), the next scheduled change and every row. A property test holds
the in-force row for a key to the row the resolver picks for a charge naming exactly that key.

"In force" is a statement about the **row**. Whether a given charge reaches it depends on the charge's region, plan
and partner and on `commerce.fee_schedule_ref.resolution_order` — the preview's question, not this read's.

`GET /api/v1/admin/fee-schedule/streams?at=` (monetization, the owner of the table) serves it: `@AdminOnly()` +
`permission.plan.read` like the list, so the Read-only Auditor may run it.

### 3. Staging fixtures, never production

`MonetizationStagingSeedContributor` (order 65, after `entitlement`) writes through the staging-seed registry, whose
guard refuses production. The entitlement contributor now publishes every plan id under the `plan` ledger kind, so
the fee contributor reads no `plans` row. It declares no `needs`: an unmet one throws and stops every later
contributor (businesses, media, role grants), so a missing plan is a deferred plan variant instead.

- **A `CA` row, in `CAD`, for each launch stream** — the one country the geo contributor seeds and the currency of
  every staging product — plus two **plan variants**: `premium` pays no ticket fee (`RSVP-4`'s premium fee
  exemption, as a row) and `organizer_pro` a lower venue-booking commission.
- **No global row.** `FEE_ENGINE` refuses a row in another currency rather than convert, and
  `LedgerService.recordPriced` does not catch `FeeCurrencyMismatchError` — so a `CAD` global row would make every
  staging charge in any other currency fail to record (q808). Outside `CA` every stream is unpriced; the contributor
  reports it as deferred.
- **Idempotent by derived id** (`seedId('fee', n)`, the `5eed0004` space) and `INSERT … ON CONFLICT (id) DO NOTHING`:
  a fee row is never edited, so a rerun leaves what it wrote — including a row an operator has since deactivated —
  and a changed fixture is a new index. Every row written gets an `admin_audit` row (`fee_schedule.seed`, no actor)
  in the same transaction; a rerun writes neither.
- **The amounts are fixtures**, each row noted `Staging fixture — not a price (PRD §12 q789)`: the platform's own
  sales keep their whole price as fee (net = gross), the auction rows carry a bid floor and ceiling, commissions are
  flat percentages, the ticket fee is a two-rung ladder so a `tiered` row exists (q809).

## Consequences

- An operator sees at once that on a fresh deployment all thirteen launch streams are unpriced, and which row prices
  a stream where it is priced.
- Staging charges earn fees in `CA`, so the finance reads (092h) have something to split.
- A stream `MON-2` gains is a compile error in the fixture table (`Record<LaunchFeeStream, …>`).
- The console over this read is TASK-092e.

## References

`packages/contracts/src/revenue-streams.ts`; `apps/api/src/modules/monetization/{staging-seed.contributor.ts,
fees/{fee.service,fee.store,admin-fees.controller,dto/fees.dto}.ts}`;
`apps/api/src/modules/entitlement/staging-seed.contributor.ts` (`SEED_PLAN_KIND`);
`apps/api/src/infra/staging-seed/staging-seed.ids.ts` (`fee`).
