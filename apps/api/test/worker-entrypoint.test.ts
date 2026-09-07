/**
 * The worker placeholder has one job with two halves: stay alive, and stop when
 * asked. Both are easy to get wrong in ways a build never reveals.
 *
 * The first version of this shell exited immediately with code 13 — "Detected
 * unsettled top-level await" — because a signal handler is not a ref'd handle
 * and so does not hold Node's event loop open. To Kubernetes that is a
 * CrashLoopBackOff, not a placeholder. These tests exist so the fix cannot be
 * removed by someone tidying up an "unused" timer.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';

import { runWorkerPlaceholder, type WorkerRole } from '../src/worker-entrypoint.js';

// Two roles have left this list: P09 gave `notification-worker` a real Nest
// bootstrap (`src/notification.ts`) and P12 gave `api-worker` one
// (`src/worker.ts`), so neither runs the placeholder at all. `indexer` is the
// last one, until P21.
const ROLES: WorkerRole[] = ['indexer'];

afterEach(() => {
  vi.useRealTimers();
  // Each run registers `once` handlers; a test that resolved has consumed its
  // own, but a failed one must not leak into the next.
  process.removeAllListeners('SIGTERM');
  process.removeAllListeners('SIGINT');
});

describe('runWorkerPlaceholder', () => {
  it.each(ROLES)('%s announces itself and names the prompt that replaces it', async (role) => {
    const lines: string[] = [];
    const running = runWorkerPlaceholder(role, (line) => lines.push(line));

    expect(lines).toHaveLength(1);
    const start = JSON.parse(lines[0] ?? '{}') as Record<string, unknown>;
    expect(start.service).toBe(role);
    expect(start.level).toBe('info');
    expect(start.msg).toMatch(/placeholder started/u);
    // The point of the line: whoever finds this process running knows it is
    // deliberate and knows what finishes it.
    expect(start.msg).toMatch(/TASK-0\d\d/u);

    // Node passes the signal name as the listener's argument; `process.emit`
    // only does so if it is given one.
    process.emit('SIGTERM', 'SIGTERM');
    await running;
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('resolves on %s and says so', async (signal) => {
    const lines: string[] = [];
    const running = runWorkerPlaceholder('indexer', (line) => lines.push(line));

    process.emit(signal, signal);
    await expect(running).resolves.toBeUndefined();

    const last = JSON.parse(lines.at(-1) ?? '{}') as Record<string, unknown>;
    expect(last.msg).toBe(`indexer received ${signal}; exiting.`);
  });

  it('holds the event loop open until it is signalled, then lets go', async () => {
    vi.useFakeTimers();
    const running = runWorkerPlaceholder('indexer', () => {});

    // A pending timer is the only thing keeping the process alive; without it
    // Node exits 13 the moment `await` finds nothing else to wait for.
    expect(vi.getTimerCount()).toBe(1);

    process.emit('SIGTERM', 'SIGTERM');
    await running;

    // And it must be cleared, or the process would linger for a full interval
    // after SIGTERM — long enough for the kubelet to escalate to SIGKILL.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('leaves a second signal to Node, rather than swallowing it', async () => {
    const running = runWorkerPlaceholder('indexer', () => {});
    expect(process.listenerCount('SIGTERM')).toBe(1);

    process.emit('SIGTERM', 'SIGTERM');
    await running;

    // `once`: the handler is gone, so an impatient supervisor's second SIGTERM
    // reaches Node's default handler and actually kills the process.
    expect(process.listenerCount('SIGTERM')).toBe(0);
  });
});
