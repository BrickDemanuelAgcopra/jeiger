/**
 * The CQL migration registry and the script's own refusal.
 *
 * `src/migrations/cql/index.ts` is a composition root, like
 * `entity-registry.ts`: a migration written but not listed there is never
 * applied, and the failure shows up as a `table does not exist` on the first
 * write rather than at boot. These assertions are what make that list checkable
 * without a Cassandra.
 */

import { describe, expect, it } from 'vitest';

import {
  CQL_MIGRATION_SOURCES,
  cqlMigrationsFor,
  keyspacesWithCqlMigrations,
} from '../../src/migrations/cql/index.js';
import {
  assertCqlTargetAllowed,
  RemoteCqlMigrationRefusedError,
} from '../../src/infra/cassandra/scripts/cql-migration-target.guard.js';
import {
  CqlMigrationRunner,
  splitCqlStatements,
  toCqlMigrationFile,
} from '../../src/infra/cassandra/cql-migration.runner.js';

describe('CQL_MIGRATION_SOURCES', () => {
  it('registers the notification log, the activity trail and the card actions against core', () => {
    // ADR-002 assigns `notification_log` to Cassandra, PDD §5.1 assigns
    // `user_audit_trail` (`AUTH-8`, P12) and `product_action_log` (`HOME-3`,
    // P20); `core` is the slice that is neither social, game nor analytics.
    expect(cqlMigrationsFor('core').map((migration) => migration.id)).toEqual([
      '0001-notification-log',
      '0002-user-audit-trail',
      '0003-product-action-log',
      // P66 · `DATE-1`: swipe history is engagement history, the same class
      // as the card actions, and the dating write path must not hold the
      // message-reading credentials `social` carries.
      '0004-swipe-actions',
    ]);
  });

  it('registers the event stream against analytics, not against core', () => {
    // `analytics_events` is PDD §5.1's, and ADR-002 puts it in its own
    // keyspace: the credentials that write a metric should not be the
    // credentials that read a notification log. P21 ships the table because
    // `SRCH-5` needs somewhere to put search analytics; P89 builds the
    // ingestion API and the rollups over it.
    expect(keyspacesWithCqlMigrations()).toEqual(['core', 'analytics', 'social', 'game']);
    expect(cqlMigrationsFor('analytics').map((migration) => migration.id)).toEqual([
      '0001-analytics-events',
    ]);
  });

  it('registers the immutable game log against game, the last of ADR-002 four', () => {
    // P58. `RPS-6` calls this log immutable and Cassandra has no triggers to
    // make that a database guarantee, so the role-scoped keyspace is part of
    // how the word is earned: the fewer credentials that can reach the table,
    // the more "nothing modifies it" is worth.
    expect(cqlMigrationsFor('game').map((migration) => migration.id)).toEqual([
      '0001-rps-game-log',
    ]);
  });

  it('registers messages and the inbox timeline against social', () => {
    // PDD §5.1 names both tables under Cassandra. `jeiger_social` is their own
    // keyspace for ADR-002's reason, which binds harder here than anywhere:
    // the credentials that write a metric must not be the credentials that can
    // read every private message in the platform.
    expect(cqlMigrationsFor('social').map((migration) => migration.id)).toEqual([
      '0001-messages',
      '0002-conversation-timeline',
      // P71 · `SOC-2`: a chat extra's payload.
      '0003-messages-payload',
    ]);
  });

  it('splits the message migration into the thread, the sender index and the dedupe table', () => {
    // `messages_by_user` is what makes `AUTH-6` erasure possible — the thread's
    // partition key is the *conversation*, and Cassandra deletes only by
    // primary key. A migration that shipped one table would leave a person's
    // messages undeletable, silently.
    const [statements] = cqlMigrationsFor('social')
      .filter((migration) => migration.id === '0001-messages')
      .map((migration) => migration.statements);

    expect(statements).toHaveLength(3);
    expect(statements?.[0]).toContain('messages');
    expect(statements?.[1]).toContain('messages_by_user');
    expect(statements?.[2]).toContain('message_client_tokens');
  });

  it('gives the inbox timeline a position table, because a clustering column cannot move', () => {
    // Bumping a conversation to the top of an inbox is delete-then-insert, and
    // the delete needs the row's *old* `last_message_at`. Without the position
    // table the inbox would show one conversation once per message ever sent.
    const [statements] = cqlMigrationsFor('social')
      .filter((migration) => migration.id === '0002-conversation-timeline')
      .map((migration) => migration.statements);

    expect(statements).toHaveLength(2);
    expect(statements?.[1]).toContain('conversation_timeline_position');
  });

  it('splits the card-action migration into its two tables', () => {
    // `product_actions_by_user` is what makes `AUTH-6` erasure possible at all —
    // Cassandra deletes only by primary key, and the log's key is the product.
    // A migration that shipped one table would leave a person's rows
    // undeletable, and nothing at runtime would say so.
    const [statements] = cqlMigrationsFor('core')
      .filter((migration) => migration.id === '0003-product-action-log')
      .map((migration) => migration.statements);

    expect(statements).toHaveLength(2);
    expect(statements?.[0]).toContain('product_action_log');
    expect(statements?.[1]).toContain('product_actions_by_user');
  });

  it('splits the swipe migration into its two tables, for the same reason', () => {
    // P66. `swipes_by_target` is how `AUTH-6` erasure finds the rows in other
    // people's partitions that name the erased account.
    const [statements] = cqlMigrationsFor('core')
      .filter((migration) => migration.id === '0004-swipe-actions')
      .map((migration) => migration.statements);

    expect(statements).toHaveLength(2);
    expect(statements?.[0]).toContain('swipe_actions');
    expect(statements?.[0]).toContain('PRIMARY KEY ((actor_id), ts, action_id)');
    expect(statements?.[1]).toContain('swipes_by_target');
    expect(statements?.[1]).toContain('PRIMARY KEY ((target_id), ts, action_id)');
    expect(statements?.join(' ')).not.toMatch(/default_time_to_live|ip_address|user_agent/iu);
  });

  it('has no keyspace with an empty list — an absent keyspace says the same thing', () => {
    for (const [keyspace, sources] of Object.entries(CQL_MIGRATION_SOURCES)) {
      expect(sources?.length, keyspace).toBeGreaterThan(0);
    }
  });

  it('gives every migration a unique, sortable id', () => {
    for (const sources of Object.values(CQL_MIGRATION_SOURCES)) {
      const ids = (sources ?? []).map((source) => source.id);
      expect(new Set(ids).size).toBe(ids.length);
      for (const id of ids) expect(id).toMatch(/^\d{4}-[a-z0-9-]+$/u);
    }
  });

  it('splits into statements a runner can apply one at a time', () => {
    const statements = cqlMigrationsFor('core')[0]?.statements ?? [];
    expect(statements).toHaveLength(2);
    expect(statements[0]).toContain('CREATE TABLE IF NOT EXISTS notification_log');
    expect(statements[1]).toContain('CREATE TABLE IF NOT EXISTS notification_log_by_id');
  });

  it('creates every table and adds every column idempotently, because there is no revert', () => {
    // P71 added the first column to an existing table: `ADD IF NOT EXISTS` is
    // Cassandra 5.0's no-op form, so a re-run after a crash changes nothing.
    for (const sources of Object.values(CQL_MIGRATION_SOURCES)) {
      for (const source of sources ?? []) {
        for (const statement of splitCqlStatements(source.cql)) {
          expect(statement, source.id).toMatch(
            /^(CREATE TABLE IF NOT EXISTS|ALTER TABLE \w+ ADD IF NOT EXISTS)/u,
          );
        }
      }
    }
  });

  it('never stores a raw address in the delivery log', () => {
    // The whole point of `address_hash`: a Cassandra keyspace has no column
    // encryption, so an email address in one is an address in every backup.
    const cql = (CQL_MIGRATION_SOURCES.core ?? [])[0]?.cql ?? '';
    expect(cql).toContain('address_hash');
    expect(cql).not.toMatch(/\bemail\b|\bphone\b/u);
  });
});

function fakeClient(execute: (query: string) => Promise<{ rows?: { id: string }[] }>) {
  return {
    execute: async (query: string) => (await execute(query)) as never,
    batch: async () => ({}) as never,
    connect: async () => undefined,
    shutdown: async () => undefined,
  };
}

describe('CqlMigrationRunner with migrations passed directly', () => {
  it('applies an in-memory migration and records it', async () => {
    // The `.ts` form exists because `api.Dockerfile` copies only `dist`: a
    // `.cql` file next to the source would not be in the image.
    const executed: string[] = [];
    const runner = new CqlMigrationRunner(
      fakeClient(async (query) => {
        executed.push(query);
        return { rows: [] };
      }),
    );

    const applied = await runner.run('jeiger_core', [
      toCqlMigrationFile({
        id: '0001-x',
        cql: 'CREATE TABLE IF NOT EXISTS x (id text PRIMARY KEY)',
      }),
    ]);

    expect(applied).toEqual(['0001-x']);
    expect(executed.some((query) => query.includes('CREATE TABLE IF NOT EXISTS x'))).toBe(true);
    expect(executed.some((query) => query.includes('cql_migrations'))).toBe(true);
  });

  it('applies nothing when the list is empty', async () => {
    let called = 0;
    const runner = new CqlMigrationRunner(
      fakeClient(async () => {
        called += 1;
        return { rows: [] };
      }),
    );
    expect(await runner.run('jeiger_core', [])).toEqual([]);
    expect(called).toBe(0);
  });

  it('applies in id order however the list was written', async () => {
    const executed: string[] = [];
    const runner = new CqlMigrationRunner(
      fakeClient(async (query) => {
        executed.push(query);
        return { rows: [] };
      }),
    );

    await runner.run('jeiger_core', [
      toCqlMigrationFile({
        id: '0002-b',
        cql: 'CREATE TABLE IF NOT EXISTS b (id text PRIMARY KEY)',
      }),
      toCqlMigrationFile({
        id: '0001-a',
        cql: 'CREATE TABLE IF NOT EXISTS a (id text PRIMARY KEY)',
      }),
    ]);

    const tables = executed.filter(
      (query) => query.startsWith('CREATE TABLE') && !query.includes('cql_migrations'),
    );
    expect(tables[0]).toContain(' a ');
    expect(tables[1]).toContain(' b ');
  });

  it('skips a migration this keyspace has already applied', async () => {
    const executed: string[] = [];
    const runner = new CqlMigrationRunner(
      fakeClient(async (query) => {
        executed.push(query);
        return query.startsWith('SELECT id') ? { rows: [{ id: '0001-a' }] } : { rows: [] };
      }),
    );

    expect(
      await runner.run('jeiger_core', [
        toCqlMigrationFile({
          id: '0001-a',
          cql: 'CREATE TABLE IF NOT EXISTS a (id text PRIMARY KEY)',
        }),
      ]),
    ).toEqual([]);
    expect(executed.some((query) => query.startsWith('CREATE TABLE IF NOT EXISTS a'))).toBe(false);
  });
});

describe('assertCqlTargetAllowed', () => {
  it('allows a local cluster', () => {
    expect(() => assertCqlTargetAllowed(['127.0.0.1', 'localhost'])).not.toThrow();
    expect(() => assertCqlTargetAllowed(['cassandra'])).not.toThrow();
  });

  it('refuses a remote one', () => {
    // CLAUDE.md: "Never run e2e/migrations against non-local DBs."
    expect(() => assertCqlTargetAllowed(['cassandra.prod.example'])).toThrow(
      RemoteCqlMigrationRefusedError,
    );
  });

  it('refuses a mixed list, because the safe reading of it is the remote one', () => {
    expect(() => assertCqlTargetAllowed(['127.0.0.1', 'cassandra.prod.example'])).toThrow(
      RemoteCqlMigrationRefusedError,
    );
  });

  it('names the remote hosts, so an operator can see what it refused', () => {
    expect(() => assertCqlTargetAllowed(['a.example', 'b.example'])).toThrow(
      /a\.example, b\.example/u,
    );
  });

  it('honours the deliberate override', () => {
    // An operator setting it is stating an intention; a developer with a stale
    // shell is not.
    expect(() => assertCqlTargetAllowed(['cassandra.prod.example'], true)).not.toThrow();
  });

  it('is case-insensitive about the host', () => {
    expect(() => assertCqlTargetAllowed(['LOCALHOST'])).not.toThrow();
  });
});
