/**
 * `GET /feed/masonry` under load — P23's fourth acceptance criterion.
 *
 * PRD §8 asks for a masonry first paint under 1.5 s on simulated 4G, and PDD
 * §18 asks for "load: masonry pagination". This measures the half of that the
 * API owns: how long a page of cards takes to serve, and how that changes as
 * a reader scrolls.
 *
 * ## It scrolls, it does not hammer one URL
 *
 * Each virtual user walks the feed the way a reader does — first page, then the
 * cursor it was given, then the next — because the two are not the same
 * measurement. The first page of a region pays for the whole ranking: the pool
 * query, the score, the arrangement and the cache write. Every page after it is
 * a Redis read, a slice, two batched hydration reads and the links. A test that
 * re-requested page one would measure a warm cache over and over and report a
 * number nobody experiences.
 *
 * The two are recorded as separate trends — `masonry_first_page_ms` and
 * `masonry_next_page_ms` — so the summary says which is which. A p95 that is
 * fine on both and terrible in aggregate would otherwise be invisible.
 *
 * ## What it deliberately does not do
 *
 * **No authentication.** `HOME-1` is a public page and the ranking does not
 * depend on the reader — `can()` is one batched peek per page and is the same
 * for every anonymous caller. Logging in would measure the token path.
 *
 * **No cache clearing between iterations.** The steady state *is* a warm
 * ordering: `feed.order_cache_seconds` is five minutes and a region's feed is
 * built once in that window however many people read it. The cold path is
 * measured by the first iteration of each new region, which is why `REGIONS`
 * exists.
 *
 * ## Each virtual user is a different reader, and that is not a bypass
 *
 * The throttler tracks the **client IP** (300 requests a minute, `default`
 * bucket) and `bootstrap.ts` sets `trust proxy`, so behind the ingress the
 * tracker is `X-Forwarded-For`. Twenty readers in production are twenty
 * addresses; a load generator is one machine. Without a per-VU address this
 * script measures the rate limiter — the first run of it did, at 99.7% 429 —
 * which says nothing about the feed.
 *
 * So each VU sends its own `X-Forwarded-For`, which makes the run represent the
 * traffic it is meant to represent. ADR-014 is explicit that a config row may
 * only *tighten* a bucket and that the code constant is the floor, so the
 * limit itself is deliberately not adjustable and this is the only honest way
 * to measure past it. `THINK_TIME_MS` keeps each of those readers under the
 * per-address limit as well.
 *
 * ## Running it
 *
 *   docker run --rm -i --add-host=host.docker.internal:host-gateway \
 *     -e BASE_URL=http://host.docker.internal:3000 -e VUS=20 \
 *     grafana/k6 run - < apps/api/test/load/masonry-pagination.k6.js
 *
 * `host.docker.internal` rather than `--network host`, because on Docker
 * Desktop (Windows and macOS) host networking does not reach the host's
 * loopback and the run silently reports 100% failures at zero milliseconds. On
 * Linux, `--network host` with `BASE_URL=http://127.0.0.1:3000` works and is
 * simpler.
 *
 * The API must be reachable and `masonry_home_v2` must be **on** — it ships off
 * (PDD §19 rolls it 10% → 100%), so a run against a fresh installation measures
 * nothing but 403s. The script `fail()`s with that in words rather than quietly
 * reporting a wonderful p95 for a refusal, and does the same for a 429.
 *
 * `docs/perf/masonry-baseline.md` records a run, its fixture and its numbers.
 */

import http from 'k6/http';
import { check, fail, sleep } from 'k6';
import { Trend, Rate, Counter } from 'k6/metrics';

const BASE_URL = __ENV.BASE_URL || 'http://127.0.0.1:3000';
const API = `${BASE_URL}/api/v1`;

/** How deep a virtual user scrolls before starting again. */
const PAGES_PER_SCROLL = Number(__ENV.PAGES_PER_SCROLL || 5);

/**
 * The country header the edge would set.
 *
 * `GeoContextMiddleware` reads it, which is what makes each of these a separate
 * region — a separate seed, a separate ordering and a separate cache entry. Two
 * of them so the run exercises a cold build as well as warm reads.
 */
const REGIONS = (__ENV.REGIONS || 'US,GB').split(',');

/**
 * Pause between pages, in milliseconds.
 *
 * A reader looks at a screenful of cards before scrolling. It also keeps each
 * simulated address inside the 300-a-minute `default` bucket: at 20 VUs and
 * 250 ms this is 80 requests a second across 20 addresses, which is four a
 * second each.
 */
const THINK_TIME_MS = Number(__ENV.THINK_TIME_MS || 250);

const firstPage = new Trend('masonry_first_page_ms', true);
const nextPage = new Trend('masonry_next_page_ms', true);
const cardsPerPage = new Trend('masonry_cards_per_page');
const scrollDepth = new Counter('masonry_pages_walked');
const cursorContinuity = new Rate('masonry_cursor_resolved');

export const options = {
  scenarios: {
    scrolling: {
      executor: 'ramping-vus',
      startVUs: 1,
      stages: [
        { duration: '30s', target: Number(__ENV.VUS || 20) },
        { duration: '1m', target: Number(__ENV.VUS || 20) },
        { duration: '15s', target: 0 },
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    /*
     * Deliberately generous, and they are a *smoke* rather than the SLO.
     * P35 sets the real numbers at 10× expected traffic; these exist so a run
     * that has broken outright — the flag off, the database gone, an ordering
     * rebuilt on every request — fails the run instead of producing a baseline
     * nobody reads.
     */
    'http_req_failed{scenario:scrolling}': ['rate<0.01'],
    masonry_first_page_ms: ['p(95)<1500'],
    masonry_next_page_ms: ['p(95)<500'],
    masonry_cursor_resolved: ['rate>0.99'],
  },
};

/**
 * A stable per-VU address.
 *
 * `10.0.0.0/8` is private space, so nothing here resembles a real client and no
 * log carries an address belonging to anybody. Stable across a VU's iterations,
 * because a reader who changed address between pages would be a different
 * throttle bucket each time and would hide the very limit this pacing respects.
 */
function readerAddress() {
  return `10.${(__VU >> 16) & 0xff}.${(__VU >> 8) & 0xff}.${__VU & 0xff}`;
}

function get(path, region, address) {
  return http.get(`${API}${path}`, {
    headers: {
      'cf-ipcountry': region,
      'x-forwarded-for': address,
      accept: 'application/json',
    },
    tags: { name: 'masonry' },
  });
}

export default function scroll() {
  const region = REGIONS[__ITER % REGIONS.length];
  const address = readerAddress();

  const first = get('/feed/masonry', region, address);
  if (first.status === 403) {
    fail(
      'masonry_home_v2 is off for this caller — turn the flag on before measuring, ' +
        'or the run reports the latency of a refusal.',
    );
  }
  if (!check(first, { 'first page is 200': (response) => response.status === 200 })) {
    fail(
      first.status === 429
        ? 'throttled — the run is measuring the rate limiter rather than the feed; ' +
            'raise THINK_TIME_MS or lower VUS'
        : `first page answered ${first.status}`,
    );
  }

  firstPage.add(first.timings.duration);
  scrollDepth.add(1);

  let body = first.json();
  cardsPerPage.add(body.items.length);

  for (let page = 1; page < PAGES_PER_SCROLL && body.hasMore; page += 1) {
    sleep(THINK_TIME_MS / 1000);

    const next = get(
      `/feed/masonry?cursor=${encodeURIComponent(body.nextCursor)}`,
      region,
      address,
    );

    const ok = check(next, { 'next page is 200': (response) => response.status === 200 });
    // The cursor is the thing under test as much as the latency: a cursor that
    // stopped resolving would show up here as a rate, not as an error rate.
    cursorContinuity.add(ok);
    if (!ok) break;

    nextPage.add(next.timings.duration);
    scrollDepth.add(1);

    body = next.json();
    cardsPerPage.add(body.items.length);
  }

  sleep(THINK_TIME_MS / 1000);
}
