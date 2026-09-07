/**
 * Refuses to run migrations against a database that is not on this machine.
 *
 * CLAUDE.md: "Never run e2e/migrations against non-local DBs." The failure this
 * prevents is not hypothetical — `DATABASE_URL` is one shell export away from
 * pointing at staging, and `migration:revert` against staging is unrecoverable
 * without a restore.
 *
 * The escape hatch is `ALLOW_REMOTE_MIGRATIONS=true`, which is how the Helm
 * pre-deploy migration job (PDD §16) runs: an operator setting it is stating an
 * intention, whereas a developer with a stale shell is not.
 */

/**
 * Hosts treated as "this machine".
 *
 * `host.docker.internal` and `docker.for.mac.localhost` are included because a
 * container running the migration reaches the developer's own Postgres through
 * them; they are no less local for being spelled differently.
 */
const LOCAL_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '0.0.0.0',
  '::1',
  '[::1]',
  'host.docker.internal',
  'docker.for.mac.localhost',
  // The compose and Helm service names, which is how a migration job inside
  // the same network reaches its store.
  'postgres',
  'cassandra',
]);

/** Thrown instead of a generic Error so a caller can tell this apart from a connection failure. */
export class RemoteMigrationRefusedError extends Error {
  constructor(readonly host: string) {
    super(
      `Refusing to run migrations against "${host}": it is not a local database. ` +
        'Set ALLOW_REMOTE_MIGRATIONS=true only if you intend to migrate a remote target.',
    );
    this.name = 'RemoteMigrationRefusedError';
  }
}

/** Thrown when `DATABASE_URL` cannot be parsed at all — a typo, not a remote host. */
export class UnparseableDatabaseUrlError extends Error {
  constructor() {
    super('DATABASE_URL is not a valid URL, so its host cannot be checked before migrating.');
    this.name = 'UnparseableDatabaseUrlError';
  }
}

/** The hostname in a connection URL, lower-cased, brackets kept for IPv6. */
export function databaseHostOf(databaseUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new UnparseableDatabaseUrlError();
  }
  return parsed.hostname.toLowerCase();
}

export function isLocalDatabaseHost(host: string): boolean {
  if (LOCAL_HOSTS.has(host)) return true;
  // `*.localhost` resolves to the loopback address by RFC 6761, and compose
  // networks hand out names like `postgres.jeiger_local`.
  return host.endsWith('.localhost');
}

/**
 * @throws {RemoteMigrationRefusedError} when the target is remote and the
 * override is not set.
 * @throws {UnparseableDatabaseUrlError} when the URL cannot be parsed.
 */
export function assertMigrationTargetAllowed(databaseUrl: string, allowRemote = false): void {
  const host = databaseHostOf(databaseUrl);
  if (isLocalDatabaseHost(host) || allowRemote) return;
  throw new RemoteMigrationRefusedError(host);
}
