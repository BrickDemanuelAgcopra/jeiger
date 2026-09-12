# Masonry pagination at 10× — the Phase 1 load gate

**P35 · TASK-035 · `HOME-1` · PDD §18 ("Load: masonry feed pagination at 10× expected traffic") · PRD §8**
**Recorded:** 2026-09-12 · **Script:** `apps/api/test/load/masonry-pagination.k6.js`
**Fixture:** `pnpm --filter api db:seed:load` (committed by this task — P23's was not)

`docs/perf/masonry-baseline.md` recorded what the feed costs at 20 concurrent readers. This records
what it costs at **200**, which is the gate PDD §18 asks for, and it records one threshold crossing
with the evidence for what caused it.

## What "10× expected traffic" means here, since no document says

**No document states expected traffic.** PRD §8 gives latency targets — masonry first paint under
1.5 s on 4G, search p95 under 500 ms — and PRD §9 gives conversion ratios; neither gives a request
rate, a concurrent-reader count or a DAU figure, and PDD §16 sizes the cluster without saying what it
is sized for. So this run states its own assumption rather than implying an authority it does not
have:

> **Expected peak = 20 concurrent readers of the masonry feed**, which is the level P23's baseline
> treated as representative of a pilot-city launch. **10× = 200 concurrent readers.**

Recorded as **PRD §12 question 182**, because the same figure is what an HPA target and a Cassandra
node count need (P37, P38) and it should not be invented three times.

## The stack it ran against

|                    |                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------- |
| Host               | one developer workstation (Windows 11), everything on the same machine                  |
| API                | **one** `api-core` process from `dist/`, built from this commit, `NODE_ENV` unset       |
| PostgreSQL / Redis | `pnpm infra:up` containers on the same host                                             |
| Media              | MinIO, but **no object was fetched** — the feed serves CDN URLs, it does not read bytes |
| k6                 | `grafana/k6` in Docker, reaching the host through `host.docker.internal`                |

**One process.** That is the single most important qualifier on every number below. PDD §16 runs
`api-core` behind an HPA; this measured one Node event loop sharing a workstation with eight
containers and a load generator.

## The fixture

`PRODUCTS=9000 pnpm --filter api db:seed:load` — ten times the baseline's catalogue, on the same six
published listings, with one approved **and published** image per product and deterministic
engagement counts.

|            |                                                                                       |
| ---------- | ------------------------------------------------------------------------------------- |
| Businesses | 6 published, no `geom` (no request in the run carries an anchor)                      |
| Products   | **9 000** `active`, each with one `approved`, `published` image                       |
| Featured   | 1 500 — one in six, exactly saturating `masonry_featured_ratio`                       |
| Engagement | deterministic `likes`/`wishlists`/`create_events`, long-tailed                        |
| Config     | every `feed.*` key at its catalogued default — so `feed.max_ranked_items` = **1 000** |
| Servable   | 9 000 of 9 000, verified by the seeder's own closing query                            |

**The pool is clamped, and that is the case worth measuring.** 9 000 candidates against
`feed.max_ranked_items` = 1 000 means the ranking scores and arranges a thousand and the cached
ordering holds a thousand — `masonry_order:US:none:all:<seed>` measured **131 059 bytes**, about
131 bytes an entry, matching the baseline's 132. A reader therefore pages 50 deep and stops, which is
the shape a large region has and the shape the baseline (900 products, nothing clamped) did not
exercise.

## The 10× run

200 virtual users, ramped over 30 s, held for 1 m, ramped down over 15 s; 250 ms of think time
between pages; five pages per scroll; two regions, so a cold build and warm reads are both exercised.

```
checks_succeeded ......... 100.00%  21845 out of 21845
http_req_failed .......... 0.00%    0 out of 21845
masonry_cursor_resolved .. 100.00%  17476 out of 17476
masonry_cards_per_page ... 20  (min 20, max 20)

masonry_first_page_ms .... avg=515.53ms med=569.53ms p(90)=752.93ms  p(95)=803.12ms  max=1.22s
masonry_next_page_ms ..... avg=517.98ms med=573.01ms p(90)=751.09ms  p(95)=807.30ms  max=1.22s

http_reqs ................ 21845   206.41/s
iterations ............... 4369    41.28/s
data_received ............ 551 MB  5.2 MB/s
```

**Three of the script's four thresholds passed; one crossed.**

| Threshold                             | Result        |         |
| ------------------------------------- | ------------- | ------- |
| `http_req_failed` < 1%                | 0.00%         | ✅ pass |
| `masonry_first_page_ms` p95 < 1500 ms | **803.12 ms** | ✅ pass |
| `masonry_next_page_ms` p95 < 500 ms   | **807.30 ms** | ❌ fail |
| `masonry_cursor_resolved` > 99%       | 100.00%       | ✅ pass |

## Why the next-page threshold crossed, and what it is not

It is **not** a regression in the feed and it is **not** the clamped pool. It is one process at
saturation, and three things in the numbers say so.

**1. The two page kinds have the same latency.** First page p95 803 ms, next page p95 807 ms. Those
are different amounts of work — a cold first page ranks and arranges a thousand products, a next page
is a Redis read, a slice and two batched hydration reads — and at 20 VUs the baseline measured them
at 36.41 ms and 36.07 ms respectively. When two workloads of different cost report the same
distribution, what is being measured is the queue in front of them, not either one.

**2. A run at 3× is nowhere near it.** The same script, same fixture, same process, 60 VUs:

```
masonry_first_page_ms .... avg=71.09ms med=61.43ms p(90)=133.34ms p(95)=164.17ms max=358.60ms
masonry_next_page_ms ..... avg=72.93ms med=62.54ms p(90)=137.06ms p(95)=165.67ms max=441.53ms
http_reqs ................ 15460   145.82/s      http_req_failed ... 0.00%
```

All four thresholds pass. So the knee is between 3× and 10×, and the three data points locate it:

| Readers       | req/s        | first page p95 | next page p95 |
| ------------- | ------------ | -------------- | ------------- |
| 20 (baseline) | 58.29/s      | 36.41 ms       | 36.07 ms      |
| 60 (3×)       | 145.82/s     | 164.17 ms      | 165.67 ms     |
| **200 (10×)** | **206.41/s** | **803.12 ms**  | **807.30 ms** |

Throughput rises 58 → 146 → 206 while offered load rises 10×. **One process tops out around 200
requests a second on this machine**, and past that every additional reader adds queueing rather than
throughput — which is exactly the curve a saturated single-threaded server draws.

**3. Nothing degraded except latency.** Zero failures, zero dropped cursors, and every page still
full at 20 cards across 21 845 requests. A feed that was thrashing its cache, rebuilding orderings
under readers, or losing rows at hydration would show here as a cursor rate or a card count, and both
are exactly 100% and exactly 20.

## What the gate actually establishes

- **The design holds at 10×.** Correctness is unchanged under ten times the load: cursors resolve,
  pages stay full, the featured ratio keeps its spacing, nothing errors. That is what the cached
  whole-ordering design was for, and it is what a load test is for.
- **PRD §8's user-facing target is still met at 10×, on one process.** "Masonry first paint < 1.5 s on
  4G" is an end-to-end client number covering network, images and render; the API's share of it at
  10× is **803 ms p95**, which leaves very little of the budget — but it is inside it, on a single
  process on a shared workstation.
- **PDD §18's 500 ms next-page figure needs more than one process at this level**, and the platform
  already has the answer: PDD §16 puts `api-core` behind an HPA on CPU and queue depth. At 146
  requests a second per process — the last level measured entirely inside the threshold — 200 readers
  needs two processes and has headroom at three. **Sizing that HPA target is P38's**, and this table
  is the input it needs.
- **What is not established:** a ceiling. Nothing here was profiled, and no attempt was made to find
  where the 206/s goes — event loop, PostgreSQL connection pool, Redis round trips or JSON
  serialisation. 551 MB over 105 s is 5.2 MB/s of response body, which is not nothing. P40's
  observability work is where that becomes answerable with a flame graph rather than a guess.

## Two gates this task did not run

Stated rather than implied, because a quality gate that quietly skips a measurement is worse than one
that records a failure.

- **1 000 concurrent Colyseus rooms** (PDD §18) — `apps/game` has no `RpsRoom` yet; it arrives with
  P59, which owns the run.
- **The notification burst on cycle open** (PDD §18) — the trigger is `rps.cycle_opened`, which P60
  owns. The notification pipeline's throughput is exercised by `notification-pipeline.integration.test.ts`
  but not under burst.

## Reproducing it

```bash
pnpm infra:up
pnpm db:migrate && pnpm db:seed
pnpm --filter api build

# The fixture. Idempotent; CLEAN=1 removes exactly what it wrote.
PRODUCTS=9000 pnpm --filter api db:seed:load

# masonry_home_v2 ships off (PDD §19). Turn it on, and clear its cache entry —
# a raw SQL write bypasses the invalidation FlagsService.setFlag performs.
docker exec jeiger-local-postgres psql -U "$POSTGRES_SUPERUSER" -d jeiger -c \
  "INSERT INTO feature_flags (key, state, rollout_pct, targeting_json)
   VALUES ('masonry_home_v2','enabled',100,'{}'::jsonb)
   ON CONFLICT (key) DO UPDATE SET state='enabled', rollout_pct=100"
docker exec jeiger-local-redis redis-cli -a "$REDIS_PASSWORD" DEL flags:v1:masonry_home_v2

node --env-file-if-exists=apps/api/.env --import ./apps/api/dist/telemetry/otel.js apps/api/dist/main.js &

docker run --rm -i --add-host=host.docker.internal:host-gateway \
  -e BASE_URL=http://host.docker.internal:3001 -e VUS=200 \
  grafana/k6 run - < apps/api/test/load/masonry-pagination.k6.js
```

`host.docker.internal` rather than `--network host`: on Docker Desktop, host networking does not
reach the host's loopback and the run silently reports 100% failures at zero milliseconds. On Linux,
`--network host` with `BASE_URL=http://127.0.0.1:3001` works and is simpler.

**Each virtual user sends its own `X-Forwarded-For` in `10.0.0.0/8`, and that is not a bypass.** The
throttler tracks the client IP (300 requests a minute, `default` bucket) and a load generator is one
machine; 200 readers in production are 200 addresses. `THINK_TIME_MS` keeps each simulated address
inside the same per-address limit a real one has — at 250 ms that is four requests a second against a
limit of five. The script `fail()`s with that explanation on a 429 and with a different one on a 403,
so a future run cannot quietly report the latency of a refusal. ADR-014 is explicit that the code
constant is the floor and a `throttle.buckets` row may only tighten it, so there is no honest way to
measure past the limit other than representing the traffic correctly.
