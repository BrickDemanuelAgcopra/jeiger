/**
 * The notification burst on cycle open — PDD §18 "Load: … notification burst
 * on cycle open" (P60 · TASK-060, `RPS-4`).
 *
 * ## What a cycle opening costs, and why it bursts
 *
 * Opening a pick window is one transaction in `GameService.openNextCycle` that
 * inserts the cycle, mirrors its deadline in Redis, schedules the close job and
 * **four countdown reminders** (`rps.reminders = [10, 1]` × two seats) on
 * `game-forfeit`, and enqueues **two `new.rps_cycle_opened` triggers**. The
 * notification worker then fans each trigger out to email, SMS, push and inbox.
 *
 * It bursts because windows open together. Every match accepted in the same
 * minute has its first window close in the same minute, and every decided
 * window opens the next one, so a popular evening arrives as a wave. This
 * script is that wave, all at once: every game in the fixture has its first
 * window opened by the same number of concurrent callers.
 *
 * ## The route it drives
 *
 * `POST /api/v1/internal/game/rooms/:gameId/start`, the room's service-token
 * route. Since P60 accepting a challenge opens cycle 1 itself, but there is no
 * route that creates a game before P61, and `start` on a `Created` game runs the
 * **same** `openNextCycle`. The fixture (`db:seed:rps-burst`) seeds `Created`
 * games between real encrypted accounts, so every trigger resolves an address
 * and renders.
 *
 * ## What it measures, and what it does not
 *
 * k6 measures the API half: how long opening a window takes while N others
 * open, and whether any open failed. The notification half (how long the
 * `notification` and channel queues take to drain the burst) is measured by
 * `rps-burst-drain.ts`, run alongside, because k6 cannot read BullMQ.
 *
 * Each virtual user sends its own `X-Forwarded-For`, for the reason the masonry
 * script gives: behind the ingress every room pod is a different address, and a
 * load generator is one machine that would otherwise measure the throttler.
 *
 * ## Running it
 *
 *   pnpm --filter api build
 *   GAMES=500 pnpm --filter api db:seed:rps-burst
 *   # api-core and api-worker running against the local stack, then:
 *   docker run --rm -i --add-host=host.docker.internal:host-gateway \
 *     -v "$PWD/apps/api/test/load:/load" \
 *     -e BASE_URL=http://host.docker.internal:3000 -e GAME_SERVICE_TOKEN=… \
 *     grafana/k6 run /load/rps-cycle-burst.k6.js
 *
 * `docs/perf/rps-cycle-burst.md` records a run, its fixture and its numbers.
 */

import http from 'k6/http';
import exec from 'k6/execution';
import { check, fail } from 'k6';
import { Counter, Rate, Trend } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';
const TOKEN = __ENV.GAME_SERVICE_TOKEN || '';
const IDS_FILE = __ENV.IDS_FILE || './rps-burst-games.json';
/** How many windows open at the same instant. */
const VUS = Number(__ENV.VUS || 100);

const GAME_IDS = JSON.parse(open(IDS_FILE));

const openMs = new Trend('rps_cycle_open_ms', true);
const openFailed = new Rate('rps_cycle_open_failed');
const opened = new Counter('rps_cycles_opened');

export const options = {
  scenarios: {
    burst: {
      // Every game exactly once, spread over VUS concurrent callers as fast as
      // they can go: the burst, not a steady rate.
      executor: 'shared-iterations',
      vus: VUS,
      iterations: GAME_IDS.length,
      maxDuration: '5m',
    },
  },
  thresholds: {
    rps_cycle_open_failed: ['rate==0'],
    rps_cycle_open_ms: ['p(95)<1500'],
  },
};

export function setup() {
  if (TOKEN === '') fail('GAME_SERVICE_TOKEN is empty: every internal route refuses without it.');
  if (GAME_IDS.length === 0) fail(`${IDS_FILE} is empty: run db:seed:rps-burst first.`);
}

export default function () {
  // `scenario.iterationInTest` is unique across VUs in shared-iterations, so
  // every game is opened exactly once.
  const index = exec.scenario.iterationInTest;
  const gameId = GAME_IDS[index % GAME_IDS.length];

  const response = http.post(`${BASE_URL}/api/v1/internal/game/rooms/${gameId}/start`, null, {
    headers: {
      'x-jeiger-service-token': TOKEN,
      'x-forwarded-for': `10.60.${String(Math.floor(__VU / 250))}.${String(__VU % 250)}`,
    },
    tags: { name: 'internal/game/rooms/:gameId/start' },
  });

  if (response.status === 401 || response.status === 403) {
    fail(
      `start refused with ${String(response.status)}: is GAME_SERVICE_TOKEN the api-core value?`,
    );
  }
  if (response.status === 429) {
    fail('start answered 429: the run measured the throttler, not the burst.');
  }

  const ok = check(response, {
    'window opened': (r) => r.status === 200 && r.json('currentCycle') === 1,
  });
  openFailed.add(!ok);
  openMs.add(response.timings.duration);
  if (ok) opened.add(1);
}
