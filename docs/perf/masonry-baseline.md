# Masonry pagination — baseline

**P23 · TASK-023 · `HOME-1` · PDD §7, §18 ("Load: masonry pagination")**
**Recorded:** 2026-09-10 · **Script:** `apps/api/test/load/masonry-pagination.k6.js`

This is a **baseline**, not an SLO. It records what the masonry costs today, on one developer
machine, against a fixture whose size is stated below — so that P35's quality gate (10× expected
traffic, p95 recorded) and P41's staging release have something to compare against, and so that a
later change that makes the feed ten times slower is visible rather than merely felt.

## What was measured

`GET /feed/masonry`, walked the way a reader scrolls: first page, then the cursor it returned, then
the next, five pages deep, then start again. The two are recorded separately because they are
different work:

- **first page** — cold, this is the whole ranking: the candidate query, PDD §7's score over the
  pool, the seeded shuffle, the arrangement, the cache write, then hydration. Warm, it is a Redis
  read and a hydration like any other page.
- **next page** — a Redis read, a slice of the cached ordering, two batched hydration reads, and
  the share and visit links.

## The stack it ran against

|                    |                                                                                         |
| ------------------ | --------------------------------------------------------------------------------------- |
| Host               | one developer workstation (Windows 11), everything on the same machine                  |
| API                | `api-core` from `dist/`, a single process, `NODE_ENV` unset                             |
| PostgreSQL / Redis | `pnpm infra:up` containers on the same host                                             |
| Media              | MinIO, but **no object was fetched** — the feed serves CDN URLs, it does not read bytes |
| k6                 | `grafana/k6:latest` in Docker, reaching the host through `host.docker.internal`         |

Everything competing for one machine's cores, which is the opposite of the deployment PDD §16
describes. Treat the numbers as a _shape_ — how the two page kinds differ, how deep the feed pages
— rather than as a capacity figure.

## The fixture

|            |                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------- |
| Businesses | 6 published, 3 in `US` and 3 in `GB`, all with a PostGIS pin                                                               |
| Products   | **900**, all `active`, each with one `approved` image (2048 × 2560)                                                        |
| Featured   | **150** — one in six, exactly saturating `masonry_featured_ratio`                                                          |
| Engagement | random `likes`/`wishlists`/`create_events` per product in `product_stats`                                                  |
| Config     | every `feed.*` key at its catalogued default (`feed.max_ranked_items` = 1000, so the whole catalogue fits in one ordering) |
| Weights    | the shipped `{featured: 1, rest: 0}` — `HOME-1`'s ordering and nothing more                                                |

900 products is deliberately just under `feed.max_ranked_items`: the pool is the entire catalogue,
which is the **most expensive** case for the cold build and the case a small region is actually in.

## The run

20 virtual users, ramped over 30 s, held for 1 m, ramped down over 15 s. 250 ms of think time
between pages. Two regions, so both a cold build and warm reads are exercised.

```
checks_succeeded ......... 100.00%  6195 out of 6195
http_req_failed .......... 0.00%    0 out of 6195
masonry_cursor_resolved .. 100.00%  4956 out of 4956

masonry_first_page_ms .... avg=18.41ms  med=16.35ms  p(90)=27.70ms  p(95)=36.41ms  max=77.71ms
masonry_next_page_ms ..... avg=18.59ms  med=16.52ms  p(90)=28.06ms  p(95)=36.07ms  max=77.62ms
masonry_cards_per_page ... 20 (min 20, max 20)

http_reqs ................ 6195   58.29/s
iterations ............... 1239   11.66/s
data_received ............ 109 MB  1.0 MB/s
```

All four thresholds passed: `http_req_failed < 1%`, first page `p95 < 1500 ms`, next page
`p95 < 500 ms`, cursor resolution `> 99%`.

### The cold build, measured on its own

The run above shows the two page kinds at the same p95, and that is expected rather than
surprising: with two regions and a five-minute `feed.order_cache_seconds`, almost every "first
page" in a 105-second run was also a warm read. The cold path was therefore measured directly, by
deleting `masonry_order:*` between requests:

```
cold (rank + arrange 900 products, then serve)   18–25 ms   [79 ms on the very first, JIT-cold]
warm (Redis read, slice, hydrate)                10–12 ms
```

So the whole ranking of a saturated 900-product region costs roughly **8–13 ms** over a warm page,
once, per region per five minutes. That is the number the cached-ordering design exists to buy, and
it is what makes it worth buying: paid per request, it would be on every scroll of every reader.

### What one ordering costs in Redis

```
masonry_order:US:none:all:<seed>   118 709 bytes   (900 entries, ~132 bytes each)
```

A full `feed.max_ranked_items` ordering is therefore about **132 kB**, held for
`feed.order_cache_seconds` per distinct region, proximity anchor and category. `none` is the anchor
here because neither `curl` nor k6 sent edge coordinates — `cf-ipcountry` establishes the region
but not a point — so the run produced one entry per region rather than one per neighbourhood.

## Three things the run establishes beyond latency

1. **Cursor continuity holds under concurrent load.** 4 956 of 4 956 cursors resolved. A cursor
   that had started restarting — because an ordering was evicted or rebuilt under a reader — would
   show here as a rate, not as an error.
2. **Every page is full.** `masonry_cards_per_page` is 20 at min and max, so nothing was dropped at
   hydration during the run.
3. **The feed pages to the bottom.** A separate scripted walk against the same fixture took the
   whole feed: **45 pages, 900 cards, 900 distinct** — no gap, no repeat — with **0**
   same-business neighbours and a tightest featured gap of exactly **6**, which is
   `masonry_featured_ratio`. That is P23's three acceptance criteria, live, over an entire feed.

## Two things the numbers do _not_ say

- **Throughput.** 58 requests a second is what 20 paced virtual users produce, not a ceiling.
  Nothing here was saturated: the run never exceeded a fraction of one machine's capacity.
- **First paint.** PRD §8's "masonry first paint < 1.5 s on simulated 4G" is a _client_ number
  covering the network, the images and the render. This measures only the API's share of it. P35
  and P108 own the end-to-end figure.

## A note on the rate limiter, because the first two runs measured it

The throttler tracks the client IP (`default` bucket: 300 requests a minute), and a load generator
is one machine. The first run of this script reported **99.7% failures** — all 429s — and a first
page p95 of _zero_, which looks like a spectacular result and is a rate limiter refusing
everything.

ADR-014 is explicit that a `throttle.buckets` row may only _tighten_ a bucket and that the code
constant is the floor, so the limit is deliberately not adjustable for a test. The script therefore
gives each virtual user its own `X-Forwarded-For` in `10.0.0.0/8` — `bootstrap.ts` sets
`trust proxy`, so that is the tracker — which makes 20 virtual users 20 readers, which is what
20 readers actually are. It is not a bypass: `THINK_TIME_MS` keeps each simulated address inside
the same 300-a-minute limit a real one has.

The script now `fail()`s with that explanation on a 429, and with a different one on a 403, so a
future run cannot quietly report the latency of a refusal.

## Reproducing it

```bash
pnpm infra:up
pnpm db:migrate
pnpm --filter api build && node --env-file-if-exists=apps/api/.env apps/api/dist/main.js

# masonry_home_v2 ships off (PDD §19). Turn it on, and clear its cache entry —
# a raw SQL write bypasses the invalidation `FlagsService.setFlag` performs.
psql "$DATABASE_URL" -c "INSERT INTO feature_flags (key, state, rollout_pct, targeting_json)
  VALUES ('masonry_home_v2','enabled',100,'{}'::jsonb)
  ON CONFLICT (key) DO UPDATE SET state='enabled', rollout_pct=100"
redis-cli DEL flags:v1:masonry_home_v2

# …seed a fixture of published businesses and imaged products, then:
docker run --rm -i --add-host=host.docker.internal:host-gateway \
  -e BASE_URL=http://host.docker.internal:3000 -e VUS=20 \
  grafana/k6 run - < apps/api/test/load/masonry-pagination.k6.js
```

On Linux, `--network host` with `BASE_URL=http://127.0.0.1:3000` works and is simpler; on Docker
Desktop it does not reach the host loopback and reports 100% failures at zero milliseconds.
