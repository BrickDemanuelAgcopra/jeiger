# `analytics` module

**PRD areas:** `ANA-1`, `HOME-6`, `CS-9`, `MON-5` · **Opened by:** P21 · TASK-021 · **Filled in by:**
P89 · TASK-089a (API) · **Source of truth:** PDD §4, §5.1 · ADR-028, ADR-115

Event ingestion, aggregation jobs, dashboards for all audiences.

## What is here

| piece            | file                                                                | does                                                                                                        |
| ---------------- | ------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| the event stream | `analytics-events.service.ts`                                       | `record()` into Cassandra `analytics_events`, `USING TTL` from `analytics.event_ttl_days`, never an account |
| funnel recorders | `event-funnel.recorder.ts`, `dating-funnel.recorder.ts`             | a counter and an `analytics_events` row per step (P47, P75)                                                 |
| ingestion        | `ingest/`, `analytics.controller.ts`                                | `POST /analytics/events`: page views and clicks a surface reports                                           |
| active accounts  | `active-users.service.ts`                                           | a HyperLogLog per UTC day, touched by `JwtAuthGuard`                                                        |
| the fact table   | `facts/analytics-fact.store.ts`                                     | `analytics_facts` + `analytics_rollup_runs`                                                                 |
| the sources      | `sources/analytics-source.registry.ts`                              | each owning module registers `factsFor(from, until)`                                                        |
| the rollups      | `rollup/`, `analytics-jobs.module.ts`                               | hourly (the stream), nightly (everything), `api-worker` only                                                |
| the read models  | `read/`, `analytics.controller.ts`, `admin-analytics.controller.ts` | the business, organizer and §40 dashboards, CSV, top subjects                                               |

The catalogue — every metric, dashboard, ratio and the client event list — is
`packages/contracts/src/analytics.ts`.

## Rules

- **Nothing here names a person.** `user_id` on `analytics_events` is always `null`, the fact
  table has no account column, and active accounts are a HyperLogLog. So there is no `AUTH-6`
  contributor, and adding one would be the sign that a rule was broken.
- **An owner answers for its own figures.** A new figure is a catalogue entry plus a line in the
  owning module's `*-analytics.source.ts`; this module never reads another module's tables.
- **Recomputed, never incremented; unmeasured is `null`.** Every write replaces one source's rows
  for one bucket; a failed source keeps its last good figures and is listed in `coverage`.
- **A figure with no producer has no catalogue entry** (PRD §12 q713).

## Boundary rules (CLAUDE.md, Backend)

- Everything lives under this folder: `analytics.module.ts`, controllers, services, DTOs, entities, repositories.
- Other modules reach this one through an exported **service interface** or a **domain event** on Redis
  Streams. They never import this module's repository and never read its tables.
- Every mutating endpoint carries `@Requires('<feature.key>')` (PDD §6) and emits a domain event.
- Product rules belong in the `config` table (PDD §21), never as constants here.
