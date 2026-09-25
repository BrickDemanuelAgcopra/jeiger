# ADR-115 — Analytics: one fact table, owners answer for their own figures, nobody on a row

- **Status:** Accepted
- **Date:** 2026-09-25
- **Task:** P89 · TASK-089a
- **Refs:** PRD `ANA-1`, `HOME-6`, `CS-9`, `MON-5` · PDD §4 (`analytics`), §5.1
  (`analytics_events` in Cassandra, "roll older analytics into Postgres aggregates"),
  §20 (risk: "strict TTLs on logs") · feature map §34, §39 row "Revenue attribution",
  §40 (`Analytics ├ Platform … Geographic`) · ADR-028 (P21's `analytics_events`) ·
  ADR-055 §7 (the event funnel) · PRD §12 questions 67, 68, 709–717

## Context

Since P21, `modules/analytics` was one write path: `AnalyticsEventsService.record()`
into Cassandra `analytics_events`, partitioned `((day, hour, event_type))`, with
`user_id` always `null` and no TTL, plus the event funnel (P47), dating funnel (P75) and
search/AI producers. Nothing read it. Feature map §34 names roughly eighty figures for
four audiences. An inventory of where each one's data lives found three kinds:

1. **Figures an owning module already records in its own tables** — reservations,
   waitlist parties, venue bookings (`restaurant`); leads and quotes (`services`); ad
   counters (`ads`); the ledger, gifts, subscriptions and the wallet (`commerce`); group
   members (`group`); events (`event`); RSVPs, check-ins, waitlist entries and ticket
   orders (`rsvp`); reviews (`content`); games (`game`); cases and detections (`trust`);
   AI usage (`ai`); product counters (`business`); Spotlights (`dating`); accounts
   (`identity`).
2. **Figures that only exist as events** — the event and dating funnels, searches,
   referrals.
3. **Figures nobody records** — page views and clicks on a business's phone, website
   and directions (the server never sees them happen), active accounts over time,
   recommendation CTR, orders, dues, calls, A/B results.

## Decision

### 1. One narrow fact table, not a table per dashboard

`analytics_facts(grain, bucket_start, source, metric, subject_type, subject_id,
dim_key, dim_value, currency, value)`: a metric about the platform, a business, a group or
a product, at most one dimension, a currency when it is money, per UTC hour or day. Four
audiences read the same facts cut differently; a table per dashboard would be a second
copy of each number to drift. The vocabulary — every metric, its unit (`count`, `minor`,
`micros`, `minutes`), whether it is a flow (`sum`) or a level (`last`), which subjects and
dimensions it has, and which source answers for it — is `ANALYTICS_METRICS` in
`@jeiger/contracts`, and each dashboard is a row of `ANALYTICS_DASHBOARDS`.

### 2. Nothing here names a person; so no erasure contributor

P21 left `analytics_events.user_id` for P89 to decide. It stays `null`. The one
per-person figure §34 asks for — daily, weekly and monthly active accounts — is counted
in a **Redis HyperLogLog per UTC day** (`ActiveUsersService`, touched by `JwtAuthGuard`,
never for an impersonated session): it answers "how many distinct accounts" to about 1%
and cannot answer "was this account active on Tuesday". WAU and MAU are `PFCOUNT` over
seven and thirty daily keys. No row in Cassandra or PostgreSQL is about a person, so there
is nothing for `AUTH-6` to erase, and the P83e test applies: "it needs no erasure
contributor" is a claim the tests pin (`record()` binds `null`; the facts table has no
account column).

### 3. Owners answer for their own figures, through a registry

A service here that queried fifteen modules' tables would be the cross-module read
CLAUDE.md forbids. `AnalyticsSourceRegistry` is the `DataRightsRegistry` shape: each
owning module registers `{ name, factsFor(from, until) }` in its own `onModuleInit`,
computes one UTC day from its own rows with a grouped query at its finest grain, and hands
the rows to `analyticsFactsOf`, which fans them out to the platform total, each subject's
total and each slice — so a platform total always equals the sum of its subjects. The
nightly pass validates every answer against the catalogue (`validateSourceFacts`: a
source may write only its own metrics, subjects, dimensions and units) and **replaces**
that source's rows for the day in one transaction.

A second registration under the same name **replaces** with a warning rather than
throwing: `api-worker` builds `GameModule` twice (q717), and a throw took the worker down
at boot in the live walk.

### 4. Recomputed, never incremented; "not measured" is a row

Every write replaces a `(source, grain, bucket)` set whole, so a rerun is harmless and a
late event or a refund posted tomorrow is picked up by recomputing the last
`analytics.recompute_days` days. `analytics_rollup_runs` records the last **success** per
bucket and source, and a later failure writes `failed_at`/`error` beside it without
clearing it — so a failing source leaves yesterday's figures readable and says why they
are stale. A read model draws a day whose source has no success as `null`, never zero,
and lists it in `coverage`. A catalogued source nobody registered in the process is
recorded as failed, so a composition root that forgot a module shows up rather than
reading as zeros.

Levels are computed **as of the end of the day** from the rows' own timestamps (members
joined by then and not gone until later; subscriptions created by then and entitling, or
ended only later), never "now" — otherwise every recomputed day would carry today's
figure. MRR prices each live subscription at its plan's current base price with the
finance console's own `monthlyAmountOf`.

### 5. The event stream: hourly, then summed

The hourly job reads one partition per stream metric for the previous UTC hour (paged),
counts it with `rollupEventRows`, and replaces that hour's facts; the nightly pass
re-reads all twenty-four hours of each recomputed day and writes the day as their sum —
only when every hour succeeded. The hour rows are what the hour-of-day charts read.

### 6. The client half, and what it may not carry

`POST /analytics/events` (`@Public()`, waived `beacon`) takes up to 25 events from the
closed `CLIENT_ANALYTICS_EVENTS` list — page views, and clicks on a business's phone,
website and directions, and product views — with an optional `source` from
`TRAFFIC_SOURCES`. **No timestamp, no region, no account and no referrer**: the server
stamps receipt time and the edge's country and records nobody. The contracts schema is
the SDK.

### 7. TTL

Every `analytics_events` write carries `USING TTL` from `analytics.event_ttl_days`
(default **90**, PDD §20's "strict TTLs on logs"), read per write and memoised for a
minute; a config read that fails uses the catalogued default, never no TTL. Once the
rollups exist the only reader of a raw row is the rollup, so a TTL no longer deletes
anything a chart draws — which was P21's objection (q68).

### 8. Who reads what

| route                                                                         | gate                                            |
| ----------------------------------------------------------------------------- | ----------------------------------------------- |
| `GET /businesses/:businessId/analytics`                                       | `permission.business.analytics` at the business |
| `GET /groups/:groupId/analytics`                                              | `permission.group.analytics` at the group       |
| `…/analytics/export` (CSV)                                                    | the same **and** `@Requires('analytics.pro')`   |
| `GET /admin/analytics/dashboards/:dashboard[/export]`, `/admin/analytics/top` | `@AdminOnly()` + `permission.analytics.view`    |

The dashboard a business or organizer sees about itself is ungated; the export is what
§29's `analytics.pro` sells (q714). Every bucket is UTC (q709).

## Consequences

- Adding a figure is a catalogue entry plus a line in the owning module's source; adding a
  dashboard is a row of `ANALYTICS_DASHBOARDS`. A figure with no producer has no entry.
- The nightly pass must run where every contributing module is instantiated — `api-worker`.
- Figures with no producer today (q713) stay absent rather than drawn as zero.
- The surfaces are TASK-089b (business and organizer dashboards, the web and phone
  beacons) and TASK-089c (§40's Analytics consoles and the dashboard tiles).
