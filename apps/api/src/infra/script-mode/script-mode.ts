/**
 * Script mode: a one-shot process that boots a deployable's graph and must take
 * no live work from it (PRD §12 q1215, TASK-108o).
 *
 * `search:reindex` boots `IndexerModule` and `db:seed:staging` boots
 * `AppModule`, because each needs the same registries those roots build — the
 * document sources, the seed contributors — and a second, hand-written list
 * would drift. But a root also starts BullMQ workers, upserts job schedules and
 * joins event-stream consumer groups, so a script booting one would take due
 * jobs and stream entries for as long as it ran (TASK-108j met exactly that in
 * `db:migrate:search`).
 *
 * One switch, read in three places that every module goes through, so a module
 * added later is covered without opting in:
 *
 *  - `QueueModule` sets BullMQ's `manualRegistration`, so no `@Processor()`
 *    becomes a `Worker` — registered or started;
 *  - `QueueService.queueFor` hands out queues whose `upsertJobScheduler` does
 *    nothing, so no schedule is written (`add` still enqueues);
 *  - `EventBusRegistry` starts no consumer loop and creates no consumer group.
 *
 * The flag is process-wide and only ever turned ON, by the side-effect import
 * `./enter-script-mode.js`, which a script makes FIRST: `QueueModule` reads it
 * when its file is evaluated (`BullModule.forRootAsync` copies its
 * `extraOptions` then), and `QueueService` refuses to construct if the flag
 * changed after that, so a misordered import fails at boot rather than quietly
 * running workers. No deployable imports it.
 */

let scriptMode = false;

/** Turns script mode on for the rest of this process. There is no way back. */
export function enterScriptMode(): void {
  scriptMode = true;
}

export function isScriptMode(): boolean {
  return scriptMode;
}
