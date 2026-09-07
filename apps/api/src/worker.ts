/**
 * `api-worker` entry point (PDD §16).
 *
 * Drains the BullMQ queues the domain modules enqueue to (settlement, reminders,
 * forfeit resolution, quota reconciliation, erasure — CLAUDE.md, Background work).
 *
 * Placeholder for now — see `worker-entrypoint.ts` for what this becomes and
 * which prompt gets it there.
 */

import { runWorkerPlaceholder } from './worker-entrypoint.js';

await runWorkerPlaceholder('api-worker');
