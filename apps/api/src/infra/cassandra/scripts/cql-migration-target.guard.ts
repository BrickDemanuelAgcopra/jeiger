/**
 * Refuses to apply CQL migrations against a cluster that is not on this machine.
 *
 * The Cassandra counterpart of `migration-target.guard.ts`, and a module of its
 * own for the same reason that one is: `migrate-cql.ts` runs its work at import
 * time, so a test that imported it to reach the guard would apply migrations.
 *
 * The definition of "local" is reused rather than restated — `isLocalDatabaseHost`
 * — so the two commands cannot disagree about it.
 */

import { isLocalDatabaseHost } from '../../database/migration-target.guard.js';

/** Thrown rather than a generic Error, matching `RemoteMigrationRefusedError`. */
export class RemoteCqlMigrationRefusedError extends Error {
  constructor(readonly hosts: readonly string[]) {
    super(
      `Refusing to run CQL migrations against ${hosts.join(', ')}: not a local cluster. ` +
        'Set ALLOW_REMOTE_MIGRATIONS=true only if you intend to migrate a remote target.',
    );
    this.name = 'RemoteCqlMigrationRefusedError';
  }
}

/**
 * @throws {RemoteCqlMigrationRefusedError} when any contact point is remote and
 * the override is not set. Any, not all: a mixed list is a misconfiguration, and
 * the safe reading of it is the remote one.
 */
export function assertCqlTargetAllowed(
  contactPoints: readonly string[],
  allowRemote = false,
): void {
  if (allowRemote) return;
  const remote = contactPoints.filter((host) => !isLocalDatabaseHost(host.toLowerCase()));
  if (remote.length > 0) throw new RemoteCqlMigrationRefusedError(remote);
}
