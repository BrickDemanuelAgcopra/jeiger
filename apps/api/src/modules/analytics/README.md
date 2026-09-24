# `analytics` module

**PRD areas:** `ANA-*` · **Opened by:** P21 · TASK-021 · **Filled in by:** P89 · TASK-089 ·
**Source of truth:** PDD §4, §5.1

Event ingestion, aggregation jobs, dashboards for all audiences

## Status

**Two slices.** `AnalyticsEventsService.record()` and the Cassandra
`analytics_events` table it writes; and (P47 · TASK-047) `EventFunnelRecorder.record(step, fact)`,
which writes PDD §17's Event funnel to the `jeiger.event.funnel{step, event_type}` counter and an
`event_funnel.<step>` row in one call. It lives here because `event` (created) and `costshare`
(every other step) both produce steps. Like every row here it carries no `user_id` (ADR-055 §7).

**That "both produce steps" is the placement rule, and it cuts both ways.** `DatingFunnelRecorder`
(P75) is here because `dating` and `trust` each produce steps. P87d's `ReferralRecorder` is **not**:
every one of `PROF-6`'s four steps comes from `ProfileRecommendationService`, so it lives in
`modules/profile` with its one producer and writes through `AnalyticsEventsService` like anything
else. If `modules/identity` ever attributes a registration to a link (PRD §12 q675) it moves here,
and its callers do not change.

P21 opened it rather than P89, for one reason: `SRCH-5` requires search analytics, PDD §5.1 already
names `analytics_events` as where events go, and a `search` module that wrote this table directly
would be exactly the cross-module table read CLAUDE.md forbids. Putting the seam in cost one file;
retrofitting it around a second writer would not have.

The partition key — `((day, hour, event_type), ts, event_id)` — is the part that cannot be changed
later without a rewrite, so it was chosen for the volume this table will actually see rather than for
the one producer it has. The migration says why.

**P89 · TASK-089 builds the rest**: the ingestion API and SDK, the hourly and nightly rollups into
Postgres read models, the business, organizer, Super Admin and dating dashboards, and — the one that
is a correctness matter rather than a feature — the `DataRightsRegistry` contributor. Until that
exists, `user_id` is written as `null` on every row, because a module that stored a person's rows
without registering an eraser is a module whose rows survive an erasure, silently.

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `analytics.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) and emits a domain event.
- Product rules belong in the `config` table (PDD §21), never as constants here.
