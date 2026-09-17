/**
 * `RPS-6`'s "immutable game logs", asserted as the property it actually is
 * (P58).
 *
 * `admin_audit` is immutable because PostgreSQL triggers refuse UPDATE, DELETE
 * and TRUNCATE on it, and `config.integration.test.ts` proves that by trying.
 * **Cassandra has no triggers**, so the same word has to be bought differently
 * here, and this file is where the purchase is checked:
 *
 *  1. the service exposes no way to modify an entry;
 *  2. no statement anywhere in the module updates or deletes the table;
 *  3. the table is keyed so that two writes cannot address the same row.
 *
 * That is a narrower guarantee than `admin_audit`'s, and stating it honestly
 * matters: *nothing in the application can modify a logged entry*, while a hand
 * at `cqlsh` with the keyspace's credentials can. The credentials are
 * role-scoped (CLAUDE.md, Security) precisely so that hand is a small set of
 * people. The integration suite proves the rows come back; this proves there is
 * no code path that could have changed them.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

import { rpsGameLogMigration } from '../../../src/migrations/cql/rps-game-log.js';
import {
  RPS_LOG_KINDS,
  RpsGameLogService,
} from '../../../src/modules/game/rps-game-log.service.js';

const MODULE_DIR = 'src/modules/game';

/** Every `.ts` file in the module, read once. */
function moduleSources(): ReadonlyMap<string, string> {
  const sources = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith('.ts')) sources.set(path, readFileSync(path, 'utf8'));
    }
  };
  walk(MODULE_DIR);
  return sources;
}

/** A keyspace client, typed so the recorded parameters can be read back off it. */
const client = () => ({
  execute: vi.fn(async (_cql: string, _params: unknown[]) => ({ rows: [] })),
});

describe('the log offers no way to change an entry', () => {
  it('exposes exactly append, appendAll and entriesFor', () => {
    const methods = Object.getOwnPropertyNames(RpsGameLogService.prototype).filter(
      (name) => name !== 'constructor',
    );

    expect(methods.toSorted()).toEqual(['append', 'appendAll', 'entriesFor']);
  });

  it('has no update, delete or truncate in its source', () => {
    const source = readFileSync(join(MODULE_DIR, 'rps-game-log.service.ts'), 'utf8');
    const statements = source.toUpperCase();

    expect(statements).not.toMatch(/\bUPDATE\s+RPS_GAME_LOG\b/u);
    expect(statements).not.toMatch(/\bDELETE\s+FROM\s+RPS_GAME_LOG\b/u);
    expect(statements).not.toMatch(/\bTRUNCATE\b/u);
  });

  it('and neither does anything else in the module', () => {
    const offenders: string[] = [];
    for (const [path, source] of moduleSources()) {
      const upper = source.toUpperCase();
      if (/\b(UPDATE|DELETE\s+FROM|TRUNCATE)\b[\s\S]{0,40}RPS_GAME_LOG/u.test(upper)) {
        offenders.push(path);
      }
    }

    expect(
      offenders,
      'rps_game_log is append-only (RPS-6); these files write to it some other way',
    ).toEqual([]);
  });

  it('never reaches the driver client, which would be a way around all of this', () => {
    const offenders: string[] = [];
    for (const [path, source] of moduleSources()) {
      // `CassandraKeyspaceClient` deliberately exposes no client (P05); a module
      // that found one could issue an unprepared statement of any kind.
      if (source.includes('.client') && source.includes('cassandra')) offenders.push(path);
    }
    expect(offenders).toEqual([]);
  });
});

describe('the table is shaped so writes cannot collide', () => {
  it('is partitioned by game and clustered by an increasing sequence', () => {
    const cql = rpsGameLogMigration.cql.toUpperCase();

    expect(cql).toContain('PRIMARY KEY ((GAME_ID), SEQ)');
    expect(cql).toContain('CLUSTERING ORDER BY (SEQ ASC)');
  });

  it('keeps the commit and the nonce, so the arithmetic can be rechecked', () => {
    // The whole value of a commit-reveal log is that a third party can
    // recompute sha256(pick ‖ nonce). A log of outcomes would be a log of
    // assertions.
    const cql = rpsGameLogMigration.cql.toLowerCase();
    for (const column of ['commit_hash', 'pick', 'nonce', 'outcome', 'reason']) {
      expect(cql).toContain(column);
    }
  });

  it('sets no TTL — evidence that a match was fair does not expire on its own', () => {
    expect(rpsGameLogMigration.cql).not.toMatch(/default_time_to_live/iu);
  });
});

describe('appending', () => {
  it('writes every field of the entry', async () => {
    const keyspace = client();
    const service = new RpsGameLogService({ for: () => keyspace } as never);

    await service.append({
      gameId: 'g1',
      seq: 3,
      kind: 'reveal',
      cycleNo: 1,
      seat: 'challenger',
      actorId: 'u1',
      commitHash: 'abc',
      pick: 'rock',
      nonce: 'def',
    });

    expect(keyspace.execute).toHaveBeenCalledTimes(1);
    const params = keyspace.execute.mock.calls[0]?.[1] ?? [];
    expect(params[0]).toBe('g1');
    expect(params[1]).toBe(3);
    expect(params).toContain('reveal');
    expect(params).toContain('challenger');
    expect(params).toContain('rock');
  });

  /*
   * The `user_audit_trail` posture: a Cassandra blip must not stop two people
   * playing a game, and PostgreSQL holds the authoritative state either way.
   * What it costs is a gap in the log — which `seq` makes visible rather than
   * silent, because the numbers no longer run consecutively.
   */
  it('never throws when Cassandra is unreachable', async () => {
    const broken = {
      execute: vi.fn(async () => {
        throw new Error('cassandra down');
      }),
    };
    const service = new RpsGameLogService({ for: () => broken } as never);

    await expect(service.append({ gameId: 'g1', seq: 1, kind: 'commit' })).resolves.toBeUndefined();
  });

  it('appends several in the order they are given', async () => {
    const keyspace = client();
    const service = new RpsGameLogService({ for: () => keyspace } as never);

    await service.appendAll([
      { gameId: 'g1', seq: 1, kind: 'commit' },
      { gameId: 'g1', seq: 2, kind: 'reveal' },
    ]);

    const seqs = keyspace.execute.mock.calls.map((call) => call[1][1]);
    expect(seqs).toEqual([1, 2]);
  });

  it('its kinds are a closed list, because the log is read by eye', () => {
    expect(RPS_LOG_KINDS).toContain('reveal_rejected');
    expect(new Set(RPS_LOG_KINDS).size).toBe(RPS_LOG_KINDS.length);
  });
});
