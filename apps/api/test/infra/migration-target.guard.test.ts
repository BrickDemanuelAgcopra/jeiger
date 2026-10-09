/**
 * The guard that stands between `pnpm db:migrate` and staging.
 *
 * CLAUDE.md: "Never run e2e/migrations against non-local DBs." The interesting
 * cases are the hosts that *look* local and are not, and the ones that look
 * remote and are.
 */

import { describe, expect, it } from 'vitest';

import {
  assertMigrationTargetAllowed,
  databaseHostOf,
  isLocalDatabaseHost,
  RemoteMigrationRefusedError,
  UnparseableDatabaseUrlError,
} from '../../src/infra/database/migration-target.guard.js';

const local = 'postgresql://jeiger_api:pw@127.0.0.1:5432/jeiger';
const remote = 'postgresql://jeiger_api:pw@db.staging.jeiger.com:5432/jeiger';

describe('databaseHostOf', () => {
  it('extracts the host, lower-cased', () => {
    expect(databaseHostOf('postgresql://u:p@DB.Staging.Jeiger.Com:5432/x')).toBe(
      'db.staging.jeiger.com',
    );
  });

  it('rejects a URL it cannot parse rather than guessing', () => {
    expect(() => databaseHostOf('not a url')).toThrow(UnparseableDatabaseUrlError);
  });
});

describe('isLocalDatabaseHost', () => {
  it.each(['localhost', '127.0.0.1', '::1', 'host.docker.internal', 'postgres'])(
    'treats %s as local',
    (host) => {
      expect(isLocalDatabaseHost(host)).toBe(true);
    },
  );

  it('treats a *.localhost name as local (RFC 6761)', () => {
    expect(isLocalDatabaseHost('jeiger.localhost')).toBe(true);
  });

  it.each(['db.staging.jeiger.com', '10.0.3.14', 'notlocalhost'])('treats %s as remote', (host) => {
    expect(isLocalDatabaseHost(host)).toBe(false);
  });

  it('does not accept a remote host that merely ends in the word localhost', () => {
    // `evil-localhost` is a real, routable name; only the `.localhost` TLD is
    // reserved for the loopback address.
    expect(isLocalDatabaseHost('evil-localhost')).toBe(false);
  });
});

describe('assertMigrationTargetAllowed', () => {
  it('allows a local target', () => {
    expect(() => assertMigrationTargetAllowed(local)).not.toThrow();
  });

  it('refuses a remote target by default', () => {
    expect(() => assertMigrationTargetAllowed(remote)).toThrow(RemoteMigrationRefusedError);
  });

  it('names the host it refused, so the message says which database was meant', () => {
    expect(() => assertMigrationTargetAllowed(remote)).toThrow(/db\.staging\.jeiger\.com/u);
  });

  it('allows a remote target only when ALLOW_REMOTE_MIGRATIONS is set', () => {
    expect(() => assertMigrationTargetAllowed(remote, true)).not.toThrow();
  });

  it('still refuses an unparseable URL even with the override set', () => {
    expect(() => assertMigrationTargetAllowed('::::', true)).toThrow(UnparseableDatabaseUrlError);
  });
});
