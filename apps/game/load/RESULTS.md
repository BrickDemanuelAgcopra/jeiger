# 1,000 concurrent rooms — load results (P59 · TASK-059)

Harness: `load/rooms.load.ts` (see its header). Run with
`pnpm --filter @jeiger/game load -- --rooms 1000 --hold-seconds 30`.

**Machine:** 13th Gen Intel Core i7-13620H, 32 GB, Windows 11, Node v22.20.0. The room server runs
in its own process; the 2,000 clients run in the driver process on the same machine.

**What is real:** `buildGameServer` (the production room, matchmaking, schema patches, WebSocket
transport), `HttpGameApi` over real HTTP, room-token verification, the client contract (move on the
API, nudge the room). **What is stubbed:** `api-core` — `test/support/fake-api.ts` applies the real
`@jeiger/contracts` rules with a fixed 5 ms delay, and presence/driver are local rather than Redis.
So these numbers are the **room server's**; `api-core` under the same traffic is a k6 concern (P60).

## Result — 2026-09-17 (after the fix below)

Raw: `results/2026-09-17-1000-rooms.json`.

|                                                                 |                                                                      |
| --------------------------------------------------------------- | -------------------------------------------------------------------- |
| Rooms open at once                                              | **1,000** (2,000 sockets), held 30 s                                 |
| Matches played to a best-of-3 result, all rooms at once         | **1,000 / 1,000**, 0 client errors, 0 failed API calls               |
| Join (matchmake + token verify + seat resolve + WS), per client | p50 225 ms · p95 390 ms · p99 429 ms (batches of 100)                |
| Deciding reveal → cycle visible in the **other** player's room  | p50 230 ms · p95 732 ms · p99 827 ms                                 |
| Whole match (2 cycles, 8 API moves, 4 nudges)                   | p50 3.8 s · p95 4.1 s                                                |
| Server RSS                                                      | 113 MB idle → 301 MB with 1,000 rooms (peak 311 MB)                  |
| Server heap                                                     | 38 MB → 182 MB (~144 KB per room with two clients)                   |
| Server CPU while holding 1,000 idle rooms for 30 s              | 3.2 s (≈ 11 % of one core: patches at 100 ms + a 20 s poll per room) |

Against the chart: `colyseus` requests 150m / 384Mi and is limited to 1 CPU / 768Mi per pod, with two
replicas. One pod holds the 1,000 rooms inside its memory limit with headroom; the idle CPU is inside
the request's order of magnitude and the burst is bounded (below).

## The defect the first run found

Raw: `results/2026-09-17-1000-rooms-before-limiter.json`.

All 1,000 matches finished, but **1,561 state reads failed** (`ECONNREFUSED`) and the p95 time for a
decided cycle to appear was **21 s**. When every room is nudged in the same instant, every room re-reads
in the same instant: the unbounded client opened ~2,000 connections at once, overflowed the API's
accept backlog, and each failed room waited for its 20 s safety poll.

A real `api-core` behind a Service would have been stampeded the same way. Two changes, both in
`apps/game`:

1. `HttpGameApi` makes at most 32 calls at once (`DEFAULT_MAX_CONCURRENT`), body read inside the slot;
2. `RoomSync` retries a failed read after 250 ms, 1 s and 3 s (`RETRY_BACKOFF_MS`) instead of waiting
   for the poll.

Same run afterwards: 0 failed reads, p95 732 ms.

## Not measured here

- **Redis presence and driver.** Every matchmaking call writes the room listing; with Redis that is a
  network round trip per join. Run against `infra/local` Redis before P41's staging release.
- **Two pods behind the ingress hash.** Needs the cluster; covered by the Helm snapshot, not by load.
- **`api-core` itself** under 10,879 state reads, 8,000 moves and 2,000 seat resolutions in ~40 s.
