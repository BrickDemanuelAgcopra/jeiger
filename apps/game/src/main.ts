/**
 * `colyseus` entry point (PDD §16), the process the image in
 * `infra/docker/colyseus.Dockerfile` runs.
 *
 * **This is a placeholder.** The authoritative RPS server — `RpsRoom` keyed by
 * `gameId`, commit-reveal, `allowReconnection(client, 300s)`, cycle deadlines in
 * Postgres and Redis (PDD §9) — lands in P59 · TASK-059. Until then this
 * process starts, says what it is, and idles until it is stopped.
 *
 * It exists because P06 builds this image, and an image whose `CMD` names a
 * file that is not in it builds green and fails on `docker run`. Exiting
 * immediately would be no better: to Kubernetes a container that returns 0 at
 * once is a CrashLoopBackOff, not a placeholder.
 *
 * Idling rather than serving is deliberate. Colyseus, its transport and the
 * room JWT verification are P59's to choose; guessing at them here would put a
 * design in the repository that no document sanctions (CLAUDE.md: never invent
 * requirements).
 */

const SERVICE = 'colyseus';

const emit = (msg: string): void => {
  process.stdout.write(
    `${JSON.stringify({ level: 'info', time: Date.now(), service: SERVICE, msg })}\n`,
  );
};

emit('colyseus placeholder started; the RPS room server lands in P59 · TASK-059.');

await new Promise<void>((resolve) => {
  // A signal handler is not a ref'd handle, so it does not hold the event loop
  // open: with nothing else pending, Node exits 13 ("Detected unsettled
  // top-level await") the moment this is awaited — a CrashLoopBackOff, not a
  // running placeholder. A ref'd timer is what keeps the process alive; P59's
  // Colyseus transport will keep it alive with a listening socket instead.
  const keepAlive = setInterval(() => {}, 60_000);

  const stop = (signal: NodeJS.Signals): void => {
    clearInterval(keepAlive);
    emit(`colyseus received ${signal}; exiting.`);
    resolve();
  };

  // `once`, so a second SIGTERM from an impatient supervisor reaches Node's
  // default handler and kills the process rather than being swallowed.
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
});
