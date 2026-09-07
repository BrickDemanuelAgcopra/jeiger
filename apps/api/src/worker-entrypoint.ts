/**
 * The shared shell behind `worker.ts`, `notification.ts` and `indexer.ts`.
 *
 * **This is a placeholder for the one role that still uses it.** PDD §16 lists
 * `api-worker`, `notification-worker` and `indexer` as deployables of their own,
 * and P06 · TASK-006 built their images — but the work one of them runs does not
 * exist yet. Two have left: P09 gave `notification-worker` the PDD §12 pipeline,
 * and P12 gave `api-worker` the `AUTH-6` erasure sweep and export builder, so
 * `src/notification.ts` and `src/worker.ts` are both real Nest application
 * contexts now. `indexer` still idles here until P21.
 *
 * It is here rather than absent because the alternative is three images whose
 * `CMD` names a file that is not in them — an image that builds green and fails
 * on `docker run`. A process that starts and reports itself is honest about
 * having nothing to do; a missing entrypoint is not.
 *
 * **What replaces it**, as P09 and P12 have already shown: a real Nest bootstrap — an
 * application context over the modules that register that role's BullMQ
 * processors, with `enableShutdownHooks()` so a rolling deploy drains rather
 * than drops the job in flight. `src/notification.ts` +
 * `src/notification-worker.module.ts` and `src/worker.ts` +
 * `src/api-worker.module.ts` are the two worked examples. When P21 does the same
 * for the indexer, this file goes.
 *
 * Deliberately absent until then:
 *   · no `AppModule` — a worker pod must not serve the API's routes;
 *   · no store connections — `InfraModule` would open Postgres, Cassandra,
 *     Redis and OpenSearch handles that nothing in the process uses;
 *   · no environment validation — `EnvModule` validates `apiEnvSchema`, and
 *     this role has a narrower schema of its own (`indexerEnvSchema` in
 *     `@jeiger/config`). Validating the wrong contract would demand a Stripe key
 *     of the indexer, so the right schema is wired in by the prompt that gives
 *     the role something to configure.
 */

/** The role this shell still stands in for, as named in `infra/docker/images.json`. */
export type WorkerRole = 'indexer';

/** How often the keep-alive timer fires. Nothing depends on the period. */
const KEEP_ALIVE_INTERVAL_MS = 60_000;

/** Which prompt replaces the placeholder for each role. */
const IMPLEMENTED_BY: Record<WorkerRole, string> = {
  indexer: 'P21 · TASK-021',
};

/**
 * Run the placeholder until the process is asked to stop.
 *
 * Resolves on SIGTERM or SIGINT so the caller can `await` it and exit 0 —
 * a container that stops cleanly on the kubelet's SIGTERM is the behaviour the
 * real worker will need, and it is worth having from the first image.
 *
 * @param role Which deployable this process is.
 * @param log Injected by the tests; defaults to stdout as JSON, matching the
 * pino line shape every other JEIGER process emits.
 */
export function runWorkerPlaceholder(
  role: WorkerRole,
  log: (line: string) => void = (line) => process.stdout.write(`${line}\n`),
): Promise<void> {
  const emit = (msg: string): void =>
    log(JSON.stringify({ level: 'info', time: Date.now(), service: role, msg }));

  emit(`${role} placeholder started; no work is registered yet (${IMPLEMENTED_BY[role]}).`);

  return new Promise<void>((resolve) => {
    // A signal handler is not a ref'd handle, so it does not hold the event
    // loop open: with nothing else pending, Node settles nothing and exits 13
    // ("Detected unsettled top-level await") the moment this promise is
    // awaited — which to Kubernetes is a CrashLoopBackOff. A ref'd timer is
    // what keeps the process alive. The real worker will not need it: its
    // BullMQ connections are ref'd handles of their own.
    const keepAlive = setInterval(() => {}, KEEP_ALIVE_INTERVAL_MS);

    const stop = (signal: NodeJS.Signals): void => {
      clearInterval(keepAlive);
      emit(`${role} received ${signal}; exiting.`);
      resolve();
    };

    // `once`, so a second SIGTERM from an impatient supervisor is left to
    // Node's default handler and kills the process rather than being swallowed.
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
  });
}
