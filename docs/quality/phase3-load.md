# Phase 3 load — the RPS results, re-run on the gated build

**P75 · TASK-075 · PDD §18 Load** ("1,000 concurrent Colyseus rooms; notification burst on
cycle open"). Recorded 2026-09-19 on the commit the gate released as `v0.3.0`.

P59 and P60 measured both scenarios when they were built. Code on both paths has changed since —
the game module's leaderboards (P64) and challenge listener (P61), the RPS confirmation announcement
and dating funnel (P75), and P75's two room-server fixes (a phone's own `Origin`; a refused
session's drop) — so the gate runs both again with the harnesses and parameters unchanged and puts
the numbers side by side.
Same machine as both earlier runs (13th Gen Intel i7-13620H, 32 GB, Windows 11, Node v22.20.0).

## 1,000 concurrent rooms (`apps/game/load/rooms.load.ts`)

`pnpm --filter @jeiger/game load -- --rooms 1000 --hold-seconds 30`. Raw:
`apps/game/load/results/2026-09-19-1000-rooms-p75.json`. What is real and what is stubbed is
unchanged from `apps/game/load/RESULTS.md` (the room server is real; `api-core` is the fake API
with a fixed 5 ms delay).

|                                                               | P59 (2026-09-17)        | **P75 (2026-09-19)**              |
| ------------------------------------------------------------- | ----------------------- | --------------------------------- |
| Rooms open at once / sockets                                  | 1,000 / 2,000           | **1,000 / 2,000**                 |
| Matches played to a result                                    | 1,000 / 1,000, 0 errors | **1,000 / 1,000, 0 errors**       |
| Join, per client (p50 · p95 · p99)                            | 225 · 390 · 429 ms      | **188 · 327 · 408 ms**            |
| Deciding reveal → visible in the other room (p50 · p95 · p99) | 230 · 732 · 827 ms      | **165 · 619 · 721 ms**            |
| Whole match (p50 · p95)                                       | 3.8 · 4.1 s             | **3.5 · 3.7 s**                   |
| Server RSS idle → all rooms (peak)                            | 113 → 301 MB (311)      | **123 → 319 MB (342)**            |
| Server heap idle → all rooms                                  | 38 → 182 MB             | **46 → 199 MB**                   |
| Server CPU over the 30 s hold                                 | 3.2 s                   | **2.4 s**                         |
| API calls: state reads · moves (commit + reveal)              | 10,879 · 8,000          | **9,170 · 8,000 (4,000 + 4,000)** |

Within the chart's `colyseus` limit (1 CPU / 768 Mi per pod) with headroom, as at P59. Memory is
~17 MB higher at 1,000 rooms; the room gained nothing per client this phase that would explain
more, and one run is not a trend.

## Notification burst on cycle open (`apps/api/test/load/rps-cycle-burst.k6.js`)

`docs/perf/rps-cycle-burst.md`'s recipe, unchanged: `GAMES=500 pnpm --filter api db:seed:rps-burst`,
one `api-core` and one `notification-worker` from `dist/` with OTel, the drain probe beside k6,
`grafana/k6` in Docker with `VUS=100`.

```
k6     rps_cycle_open_failed   0.00%  (0 of 500)
       rps_cycle_open_ms       avg 458 ms · med 451 ms · p90 536 ms · p95 573 ms · max 695 ms
       total                   500 windows in 2.4 s (207 opens/s)
       thresholds              rate==0 ✓   p(95)<1500 ✓

drain  drained true · drainedMs 17,470 · peakPending 906 · failed 0
       timersAdded 2,500 · timersExpected 2,500   (500 closes + 2,000 reminders)
```

|                        | P60 (2026-09-17) | **P75 (2026-09-19)** |
| ---------------------- | ---------------- | -------------------- |
| Windows opened, failed | 500, 0           | **500, 0**           |
| Open latency p95       | 659 ms           | **573 ms**           |
| Throughput             | 180 opens/s      | **207 opens/s**      |
| Notification drain     | 19.8 s, 0 failed | **17.5 s, 0 failed** |
| Timers scheduled       | 2,500 / 2,500    | **2,500 / 2,500**    |

The fixture was removed afterwards (`CLEAN=1 GAMES=500 pnpm --filter api db:seed:rps-burst`).

## What these runs still do not cover

Unchanged from P59/P60, and restated so the gate does not read as more than it is: the room run
stubs `api-core` and uses local presence rather than Redis; neither run crosses two pods behind the
ingress hash; the burst's email and SMS are `no_address` for account recipients (PRD §12 q247); and
no run here is on the staging cluster. P75's own additions — `event.confirmed` from an RPS
confirmation (q455) and the dating funnel counter — are one publish and one counter increment per
decided match, inside `afterCommit`, and do not appear in either scenario's hot path.
