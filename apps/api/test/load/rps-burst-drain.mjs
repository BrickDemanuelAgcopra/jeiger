/**
 * The notification half of the cycle-open burst (P60, PDD §18): how long the
 * notification queues take to drain what `rps-cycle-burst.k6.js` enqueued, and
 * whether the timers the burst scheduled are all there.
 *
 * k6 cannot read BullMQ, so this runs beside it. Start it **before** the k6 run:
 * it snapshots the queues, waits for work to appear, then samples every
 * 250 ms until the notification queues are empty again, and prints one JSON
 * object — the numbers `docs/perf/rps-cycle-burst.md` records.
 *
 *   REDIS_URL=redis://:…@127.0.0.1:6379 GAMES=500 \
 *     node apps/api/test/load/rps-burst-drain.mjs
 *
 * What it asserts, and exits non-zero on:
 *   · the burst drained (every notification queue back to zero waiting+active)
 *     within `DRAIN_TIMEOUT_S`;
 *   · no job failed on any of them;
 *   · `game-forfeit` gained at least `GAMES × (1 + 4)` delayed jobs — one close
 *     and four reminders per opened window (`rps.reminders = [10, 1]` × 2 seats).
 *
 * Plain JavaScript and the published `bullmq`/`ioredis` packages, so it needs
 * no build. The queue names and prefix restate `queue.constants.ts`;
 * `test/load/rps-burst-drain.test.ts` fails if they drift.
 */

/* oxlint-disable no-await-in-loop -- a probe samples the same queues over time;
   each sample must finish before the next is taken. */

import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const QUEUE_KEY_PREFIX = 'jeiger:bull';
export const NOTIFICATION_QUEUES = [
  'notification',
  'notification-email',
  'notification-sms',
  'notification-push',
  'notification-inbox',
];
export const TIMER_QUEUE = 'game-forfeit';
/** One close job and four reminders per window, with the PDD §21 defaults. */
export const JOBS_PER_WINDOW = 5;

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function counts(queues) {
  const entries = await Promise.all(
    queues.map(async (queue) => [
      queue.name,
      await queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'),
    ]),
  );
  return Object.fromEntries(entries);
}

const pending = (snapshot) =>
  NOTIFICATION_QUEUES.reduce(
    (sum, name) => sum + (snapshot[name]?.waiting ?? 0) + (snapshot[name]?.active ?? 0),
    0,
  );

async function main() {
  const games = Number(process.env.GAMES ?? 500);
  const timeoutMs = Number(process.env.DRAIN_TIMEOUT_S ?? 300) * 1000;
  const connection = new Redis(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379', {
    maxRetriesPerRequest: null,
  });
  const queues = [...NOTIFICATION_QUEUES, TIMER_QUEUE].map(
    (name) => new Queue(name, { connection, prefix: QUEUE_KEY_PREFIX }),
  );

  try {
    const before = await counts(queues);
    console.error('waiting for the burst to start…');
    const waitingSince = Date.now();
    while (pending(await counts(queues)) === 0) {
      if (Date.now() - waitingSince > timeoutMs) {
        throw new Error('no notification work appeared: did the k6 run reach api-core?');
      }
      await sleep(100);
    }
    const startedAt = Date.now();

    let peak = 0;
    let last;
    while (Date.now() - startedAt < timeoutMs) {
      last = await counts(queues);
      peak = Math.max(peak, pending(last));
      if (pending(last) === 0) break;
      await sleep(250);
    }
    const drainedMs = Date.now() - startedAt;
    const after = await counts(queues);

    const completedDelta = Object.fromEntries(
      NOTIFICATION_QUEUES.map((name) => [
        name,
        (after[name]?.completed ?? 0) - (before[name]?.completed ?? 0),
      ]),
    );
    const failedDelta = NOTIFICATION_QUEUES.reduce(
      (sum, name) => sum + (after[name]?.failed ?? 0) - (before[name]?.failed ?? 0),
      0,
    );
    const timersAdded = (after[TIMER_QUEUE]?.delayed ?? 0) - (before[TIMER_QUEUE]?.delayed ?? 0);

    const result = {
      games,
      drained: pending(after) === 0,
      drainedMs,
      peakPending: peak,
      completed: completedDelta,
      failed: failedDelta,
      timersAdded,
      timersExpected: games * JOBS_PER_WINDOW,
    };
    console.log(JSON.stringify(result, null, 2));

    if (!result.drained || result.failed > 0 || result.timersAdded < result.timersExpected) {
      process.exitCode = 1;
    }
  } finally {
    await Promise.all(queues.map((queue) => queue.close()));
    await connection.quit();
  }
}

// Run only as a script, so the test can import the constants without starting a probe.
if (process.argv[1]?.replaceAll('\\', '/').endsWith('/rps-burst-drain.mjs')) {
  await main();
}
